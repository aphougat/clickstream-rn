/**
 * SurveyAnalytica Clickstream React Native SDK — TypeScript declarations
 * @version 1.0.0
 */

// ---------------------------------------------------------------------------
// Event shapes
// ---------------------------------------------------------------------------

export interface SADeviceInfo {
  /** "ios" | "android" | "other" */
  platform: string;
  /** Raw Platform.OS value from react-native */
  os: string;
}

export interface SAEvent {
  type: "event";
  contactId: string | null;
  sessionId: string | null;
  event: string;
  properties: Record<string, unknown>;
  device: SADeviceInfo | null;
  ts: string;
}

export interface SAUidTransitionEvent {
  type: "uid_transition";
  oldId: string;
  newId: string;
  sessionId: string | null;
  device: SADeviceInfo | null;
  ts: string;
}

// ---------------------------------------------------------------------------
// Init options
// ---------------------------------------------------------------------------

export interface SAClickstreamOptions {
  /**
   * Base URL of the SurveyAnalytica backend.
   * Example: "https://api.surveyanalytica.com"
   * Required.
   */
  saEndpoint: string;

  /**
   * Contact ID extracted from an incoming deep link (?sa_cid=<id>).
   * When provided and different from the stored identity, a uid_transition
   * event is emitted automatically.
   */
  deepLinkContactId?: string;
}

// ---------------------------------------------------------------------------
// SAClickstream singleton
// ---------------------------------------------------------------------------

export interface SAClickstreamClient {
  /**
   * Initialize the SDK. Must be called before any other method.
   *
   * Resolves the visitor identity from AsyncStorage (generates a UUID on first
   * run). Events called before init resolves are buffered and sent once ready.
   *
   * @param workflowId  - The SA workflow ID that receives events
   * @param apiKey      - API key sent as the `code` request header
   * @param options     - Configuration options (saEndpoint is required)
   * @returns Promise that resolves when identity is loaded and SDK is ready
   */
  init(
    workflowId: string,
    apiKey: string,
    options: SAClickstreamOptions,
  ): Promise<void>;

  /**
   * Track a named behavioral event.
   *
   * @param eventName  - Descriptive name, e.g. "add_to_cart"
   * @param properties - Arbitrary key/value properties
   */
  track(eventName: string, properties?: Record<string, unknown>): void;

  /**
   * Track a screen view. Call this from screen components, or use the
   * `useSAPage` hook instead for automatic mount-time tracking.
   *
   * @param screenName - Name of the screen, e.g. "ProductDetail"
   * @param properties - Additional properties merged into the page_view event
   */
  page(screenName: string, properties?: Record<string, unknown>): void;

  /**
   * Associate the current anonymous visitor with a known contact ID.
   * Emits a uid_transition event, then flushes any queued events.
   *
   * @param contactId - The known contact/user ID from your system
   */
  identify(contactId: string): void;

  /**
   * Set tracking consent.
   *
   * - `setConsent(false)` — immediately stops all tracking and clears the
   *   pending event queue. No further events are sent until consent is restored.
   * - `setConsent(true)`  — resumes tracking.
   *
   * @param given - true to enable tracking, false to disable
   */
  setConsent(given: boolean): void;
}

export declare const SAClickstream: SAClickstreamClient;

// ---------------------------------------------------------------------------
// useSAPage hook
// ---------------------------------------------------------------------------

/**
 * React hook that calls `SAClickstream.page()` when a screen component mounts.
 *
 * @param screenName - Name of the screen to record
 * @param properties - Optional additional properties for the page_view event
 *
 * @example
 * ```tsx
 * import { useSAPage } from '@surveyanalytica/clickstream-rn';
 *
 * function ProductDetailScreen({ productId }: { productId: string }) {
 *   useSAPage('ProductDetail', { productId });
 *   return <View>...</View>;
 * }
 * ```
 */
export declare function useSAPage(
  screenName: string,
  properties?: Record<string, unknown>,
): void;

export default SAClickstream;
