/**
 * SurveyAnalytica Clickstream React Native SDK
 * Captures behavioral events and sends them to the SA workflow engine.
 * @version 1.0.0
 */

import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect } from "react";

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

/**
 * UUID v4 generator — pure JS, no crypto module required.
 * React Native's Hermes engine does not expose crypto.randomUUID reliably,
 * so we always use the Math.random-based fallback.
 */
function generateUUID() {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function now() {
  return new Date().toISOString();
}

/**
 * Resolves device info from react-native's Platform module only.
 * No react-native-device-info dependency.
 */
function getDeviceInfo() {
  const os = Platform.OS; // "ios" | "android" | "web" | "windows" | "macos"
  const platform = os === "ios" || os === "android" ? os : "other";
  return {
    platform,
    os,
  };
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const STORAGE_KEY = "sa_id";
const MAX_BATCH_SIZE = 20;
const FLUSH_DEBOUNCE_MS = 500;
const MAX_RETRY_ATTEMPTS = 3;

// ---------------------------------------------------------------------------
// Core SDK factory
// ---------------------------------------------------------------------------

function createClient() {
  // --- State ---
  let _workflowId = null;
  let _apiKey = null;
  let _saEndpoint = null;
  let _contactId = null;
  let _sessionId = null;
  let _consentGiven = true;
  let _queue = [];
  let _flushTimer = null;
  let _initialized = false;
  let _initPromise = null;
  let _device = null;

  // Pre-init queue: holds events emitted before init resolves.
  // These are drained once init completes.
  let _preInitQueue = [];

  // ---------------------------------------------------------------------------
  // Internal helpers
  // ---------------------------------------------------------------------------

  function _getEndpointUrl() {
    const base = _saEndpoint.replace(/\/+$/, "");
    return base + "/api/v1/clickstream/" + _workflowId;
  }

  /**
   * Retry-aware fetch.
   * React Native's fetch does not support `keepalive`, so we omit it.
   * Exponential backoff: 1s → 2s → 4s.
   */
  function _fetchWithRetry(url, body, attempt) {
    attempt = attempt || 1;
    return fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        code: _apiKey,
      },
      body: JSON.stringify(body),
    })
      .then(function (res) {
        if (!res.ok) {
          throw new Error("[SAClickstream] HTTP " + res.status);
        }
        return res;
      })
      .catch(function (err) {
        if (attempt >= MAX_RETRY_ATTEMPTS) {
          // Silently drop after max retries — avoid crashing the app
          return null;
        }
        const delayMs = Math.pow(2, attempt - 1) * 1000; // 1000, 2000, 4000
        return new Promise(function (resolve) {
          setTimeout(function () {
            resolve(_fetchWithRetry(url, body, attempt + 1));
          }, delayMs);
        });
      });
  }

  function _flush() {
    if (_flushTimer) {
      clearTimeout(_flushTimer);
      _flushTimer = null;
    }
    if (_queue.length === 0) return;

    const batch = _queue.slice();
    _queue = [];

    _fetchWithRetry(_getEndpointUrl(), { batch: batch }, 1);
  }

  function _scheduleFlush() {
    if (_flushTimer) clearTimeout(_flushTimer);
    _flushTimer = setTimeout(function () {
      _flush();
    }, FLUSH_DEBOUNCE_MS);
  }

  function _enqueue(event) {
    if (!_consentGiven) return;

    if (!_initialized) {
      // Buffer events that arrive before init resolves
      _preInitQueue.push(event);
      return;
    }

    _queue.push(event);
    if (_queue.length >= MAX_BATCH_SIZE) {
      _flush();
    } else {
      _scheduleFlush();
    }
  }

  function _drainPreInitQueue() {
    if (_preInitQueue.length === 0) return;
    const buffered = _preInitQueue.slice();
    _preInitQueue = [];
    buffered.forEach(function (evt) {
      _enqueue(evt);
    });
  }

  function _buildEvent(eventName, properties, contactIdOverride) {
    return {
      type: "event",
      contactId: contactIdOverride || _contactId,
      sessionId: _sessionId,
      event: eventName,
      properties: properties || {},
      device: _device,
      ts: now(),
    };
  }

  /**
   * uid_transition is sent immediately as its own batch, not debounced.
   * It signals that two IDs refer to the same person.
   */
  function _emitUidTransition(oldId, newId) {
    const payload = {
      type: "uid_transition",
      oldId: oldId,
      newId: newId,
      sessionId: _sessionId,
      device: _device,
      ts: now(),
    };
    _fetchWithRetry(_getEndpointUrl(), { batch: [payload] }, 1);
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  /**
   * Initialize the SDK.
   *
   * This is async because identity resolution requires AsyncStorage.
   * Events queued before init resolves are buffered and sent afterwards.
   *
   * @param {string} workflowId - The SA workflow ID
   * @param {string} apiKey - The API key (sent as `code` header)
   * @param {Object} options
   * @param {string} options.saEndpoint - Base URL of the SA backend (required)
   * @param {string} [options.deepLinkContactId] - Contact ID extracted from deep link (?sa_cid=)
   * @returns {Promise<void>}
   */
  function init(workflowId, apiKey, options) {
    if (!workflowId || !apiKey) {
      console.error("[SAClickstream] workflowId and apiKey are required.");
      return Promise.resolve();
    }
    if (!options || !options.saEndpoint) {
      console.error("[SAClickstream] options.saEndpoint is required.");
      return Promise.resolve();
    }

    // Guard: if init was already called, return the existing promise
    if (_initPromise) {
      return _initPromise;
    }

    _workflowId = workflowId;
    _apiKey = apiKey;
    _saEndpoint = options.saEndpoint;
    _sessionId = generateUUID();
    _device = getDeviceInfo();

    _initPromise = AsyncStorage.getItem(STORAGE_KEY)
      .then(function (storedId) {
        const resolvedId = storedId || generateUUID();

        // Handle deep link contact ID (sa_cid equivalent for RN)
        const cid = options.deepLinkContactId || null;

        if (cid && cid !== resolvedId) {
          // Temporarily mark as initialized so _fetchWithRetry can fire
          _contactId = resolvedId;
          _initialized = true;
          _emitUidTransition(resolvedId, cid);
          _contactId = cid;
        } else {
          _contactId = resolvedId;
          _initialized = true;
        }

        return AsyncStorage.setItem(STORAGE_KEY, _contactId);
      })
      .then(function () {
        _initialized = true;
        _drainPreInitQueue();
      })
      .catch(function (err) {
        // AsyncStorage failure — degrade gracefully with an in-memory ID
        console.warn("[SAClickstream] AsyncStorage error during init:", err);
        if (!_contactId) {
          _contactId = generateUUID();
        }
        _initialized = true;
        _drainPreInitQueue();
      });

    return _initPromise;
  }

  /**
   * Track a named event with optional properties.
   *
   * @param {string} eventName
   * @param {Object} [properties]
   */
  function track(eventName, properties) {
    if (!eventName) {
      console.warn("[SAClickstream] track() requires an eventName.");
      return;
    }
    if (!_consentGiven) return;
    _enqueue(_buildEvent(eventName, properties || {}));
  }

  /**
   * Track a screen view. Call this from screen components (or use useSAPage).
   *
   * @param {string} screenName - Name of the screen
   * @param {Object} [properties] - Additional properties
   */
  function page(screenName, properties) {
    if (!screenName) {
      console.warn("[SAClickstream] page() requires a screenName.");
      return;
    }
    if (!_consentGiven) return;
    const props = Object.assign({ screen: screenName }, properties || {});
    _enqueue(_buildEvent("page_view", props));
  }

  /**
   * Associate the current session with a known contact ID.
   * Emits a uid_transition event and flushes any pending queue.
   *
   * @param {string} contactId
   */
  function identify(contactId) {
    if (!contactId) {
      console.warn("[SAClickstream] identify() requires a contactId.");
      return;
    }
    if (!_consentGiven) return;

    const oldId = _contactId;
    _contactId = contactId;

    // Persist new identity
    AsyncStorage.setItem(STORAGE_KEY, contactId).catch(function (err) {
      console.warn("[SAClickstream] AsyncStorage error during identify:", err);
    });

    if (oldId && oldId !== contactId && _initialized) {
      _emitUidTransition(oldId, contactId);
    }

    // Flush events that were attributed to the old ID
    _flush();
  }

  /**
   * Set consent state. When consent is revoked (false), no further events
   * are queued or sent. When restored (true), tracking resumes.
   *
   * @param {boolean} given
   */
  function setConsent(given) {
    if (given === false) {
      _consentGiven = false;
      // Drop any pending events — do not send after consent revoked
      if (_flushTimer) {
        clearTimeout(_flushTimer);
        _flushTimer = null;
      }
      _queue = [];
      _preInitQueue = [];
    } else {
      _consentGiven = true;
    }
  }

  return {
    init,
    track,
    page,
    identify,
    setConsent,
  };
}

// ---------------------------------------------------------------------------
// Singleton
// ---------------------------------------------------------------------------

const SAClickstream = createClient();

// ---------------------------------------------------------------------------
// useSAPage React hook
// ---------------------------------------------------------------------------

/**
 * React hook that calls SAClickstream.page() when a screen mounts.
 *
 * Usage:
 *   function HomeScreen() {
 *     useSAPage('Home', { section: 'dashboard' });
 *     return <View>...</View>;
 *   }
 *
 * @param {string} screenName - Name of the screen
 * @param {Object} [properties] - Additional properties merged into the page event
 */
function useSAPage(screenName, properties) {
  useEffect(
    function () {
      if (screenName) {
        SAClickstream.page(screenName, properties);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [screenName],
  );
}

export { SAClickstream, useSAPage };
export default SAClickstream;
