import { accountKey, record, reserve, sentryEnabled } from "./monitoring";
type SentryModule = typeof import('@sentry/react');
type SentryScopeCallback = (scope: import('@sentry/react').Scope) => void;
type SentryUser = Parameters<SentryModule['setUser']>[0];
type SentryCaptureContext = Parameters<SentryModule['captureException']>[1];
type SentrySeverityLevel = Parameters<SentryModule['captureMessage']>[1];

const SENTRY_DSN = import.meta.env.VITE_SENTRY_DSN as string | undefined;
let sentryModulePromise: Promise<SentryModule | null> | null = null;
let sentryInitPromise: Promise<SentryModule | null> | null = null;

// Errors to ignore — high volume, low signal
const IGNORED_ERROR_PATTERNS = [
  /loading.*(chunk|module)/i,
  /dynamically imported module/i,
  /failed to fetch/i,
  /ResizeObserver/i,
  /AbortError/i,
  /network\s*(error|timeout)/i,
  /NotAllowedError/i,
  /supabase.*realtime/i,
  /REALTIME_SUBSCRIBE/i,
];

async function loadSentryModule(): Promise<SentryModule | null> {
  if (!sentryEnabled || !SENTRY_DSN) return null;
  if (sentryModulePromise) return sentryModulePromise;

  sentryModulePromise = import('@sentry/react')
    .then((module) => module)
    .catch((error) => {
      if (import.meta.env.DEV) {
        console.warn('[Sentry] Failed to load SDK:', error);
      }
      sentryModulePromise = null;
      return null;
    });

  return sentryModulePromise;
}

async function ensureSentryInitialized(): Promise<SentryModule | null> {
  if (!sentryEnabled || !SENTRY_DSN) return null;
  if (sentryInitPromise) return sentryInitPromise;

  sentryInitPromise = loadSentryModule()
    .then((SentrySdk) => {
      if (!SentrySdk) return null;

      SentrySdk.init({
        dsn: SENTRY_DSN,
        environment: import.meta.env.MODE,
        enabled: true,
        release: __APP_VERSION__,
        debug: import.meta.env.DEV,

        sendDefaultPii: false,
        sendClientReports: false,
        defaultIntegrations: false,
        integrations: [SentrySdk.globalHandlersIntegration(), SentrySdk.dedupeIntegration()],
        transportOptions: { fetchOptions: { referrerPolicy: "no-referrer", credentials: "omit" } },
        async beforeSend(event) {
          const exception = event.exception?.values?.[0];
          const message = exception?.value || event.message || "";
          if (IGNORED_ERROR_PATTERNS.some(pattern => pattern.test(message))) return null;
          const status = Number(event.contexts?.response?.status_code);
          if (status >= 400 && status < 500) return null;

          // Rebuild from an allowlist. Never forward request bodies, breadcrumbs,
          // free-form error messages, React props, URLs or application state.
          const type = /^(Type|Range|Reference|Syntax|URI|Eval)?Error$/.test(exception?.type || "")
            ? exception!.type! : "Error";
          const critical = /^\[Critical\] [a-z_]{1,60}$/.test(message) ? message : undefined;
          const frames = (exception?.stacktrace?.frames || []).flatMap(frame => {
            const asset = frame.filename?.match(/\/assets\/[a-zA-Z0-9_.-]+\.js$/)?.[0];
            return asset ? [{ filename: asset, lineno: frame.lineno, colno: frame.colno, in_app: true }] : [];
          });
          const last = frames[frames.length - 1];
          if (!reserve("sentry", critical || [type, last?.filename, last?.lineno, last?.colno].join(":"))) return null;
          record("error");
          const id = event.user?.id ? await accountKey(String(event.user.id)).catch(() => undefined) : undefined;
          return {
            type: event.type, event_id: event.event_id, timestamp: event.timestamp, platform: "javascript",
            release: event.release, environment: event.environment, level: event.level,
            user: id ? { id } : undefined,
            exception: { values: [{ type, value: critical || "Application error", stacktrace: { frames } }] },
          };
        },
      });

      return SentrySdk;
    })
    .catch((error) => {
      if (import.meta.env.DEV) {
        console.warn('[Sentry] Initialization failed:', error);
      }
      sentryInitPromise = null;
      return null;
    });

  return sentryInitPromise;
}

function withSentry(action: (SentrySdk: SentryModule) => void) {
  void ensureSentryInitialized().then((SentrySdk) => {
    if (SentrySdk) {
      action(SentrySdk);
    }
  });
}

export function initSentry() {
  return ensureSentryInitialized();
}

export const Sentry = {
  captureException(error: unknown, context?: SentryCaptureContext) {
    withSentry((SentrySdk) => {
      SentrySdk.captureException(error, context);
    });
  },
  captureMessage(message: string, level?: SentrySeverityLevel) {
    withSentry((SentrySdk) => {
      SentrySdk.captureMessage(message, level);
    });
  },
  setUser(user: SentryUser) {
    withSentry((SentrySdk) => {
      SentrySdk.setUser(user);
    });
  },
  withScope(callback: SentryScopeCallback) {
    withSentry((SentrySdk) => {
      SentrySdk.withScope(callback);
    });
  },
};

// Type declaration for the build-time version
declare const __APP_VERSION__: string;
