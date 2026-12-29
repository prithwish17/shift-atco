import {
  createContext,
  ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { useLocation } from "react-router-dom";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { safeStorage } from "@/lib/safeStorage";
import {
  getNotificationPermissionState,
  isNotificationPermissionSupported,
  isPushSupported,
  subscribeToPush,
} from "@/utils/pushSubscription";
import type { PushStatus } from "@/hooks/usePushNotifications";

const INSTALL_DISMISSED_KEY = "installDismissed";
const NOTIFICATION_DISMISSED_KEY = "notificationDismissed";
const NOTIFICATION_ENABLED_KEY = "notificationEnabled";
const INSTALL_DELAY_MS = 6000;
const NOTIFICATION_DELAY_MS = 9000;
const AUTH_ROUTES = new Set(["/", "/login", "/register", "/forgot-password", "/setup-admin"]);

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

interface PWAOnboardingContextValue {
  isInstalled: boolean;
  canInstall: boolean;
  shouldShowInstallBanner: boolean;
  shouldShowNotificationBanner: boolean;
  shouldShowIOSInstallHint: boolean;
  notificationPermission: NotificationPermission | "unsupported";
  deviceId: string | null;
  notificationStatus: PushStatus;
  isWorking: boolean;
  installApp: () => Promise<void>;
  dismissInstall: () => void;
  enableNotifications: () => Promise<void>;
  dismissNotifications: () => void;
}

const PWAOnboardingContext = createContext<PWAOnboardingContextValue | undefined>(undefined);

function readStoredFlag(key: string): boolean {
  return safeStorage.getItem(key) === "true";
}

function writeStoredFlag(key: string, value: boolean) {
  safeStorage.setItem(key, String(value));
}

function detectInstalledState() {
  if (typeof window === "undefined") return false;

  const standaloneDisplay = window.matchMedia("(display-mode: standalone)").matches;
  const iosStandalone = Boolean((window.navigator as Navigator & { standalone?: boolean }).standalone);

  return standaloneDisplay || iosStandalone;
}

function detectIOS() {
  if (typeof window === "undefined") return false;

  const ua = window.navigator.userAgent.toLowerCase();
  return /iphone|ipad|ipod/.test(ua);
}

export function PWAOnboardingProvider({ children }: { children: ReactNode }) {
  const location = useLocation();
  const { toast } = useToast();
  const { user, loading } = useAuth();
  const [isInstalled, setIsInstalled] = useState(detectInstalledState);
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [installDismissed, setInstallDismissed] = useState(() => readStoredFlag(INSTALL_DISMISSED_KEY));
  const [notificationDismissed, setNotificationDismissed] = useState(() => readStoredFlag(NOTIFICATION_DISMISSED_KEY));
  const connecting = useRef(false);
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [notificationEnabled, setNotificationEnabled] = useState(() => readStoredFlag(NOTIFICATION_ENABLED_KEY));
  const [installDelayElapsed, setInstallDelayElapsed] = useState(false);
  const [notificationDelayElapsed, setNotificationDelayElapsed] = useState(false);
  const [hasMeaningfulAction, setHasMeaningfulAction] = useState(false);
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission | "unsupported">(
    getNotificationPermissionState()
  );
  const [isWorking, setIsWorking] = useState(false);
  const [notificationStatus, setNotificationStatus] = useState<PushStatus>("idle");
  const hasShownInstallLog = useRef(false);
  const hasShownNotificationLog = useRef(false);
  const isIOS = detectIOS();
  const canInstall = !isInstalled && Boolean(deferredPrompt);
  const shouldShowInstallBanner = canInstall && installDelayElapsed && !installDismissed;
  const canAskForNotifications = isPushSupported() && isNotificationPermissionSupported();
  const shouldShowNotificationBanner =
    !shouldShowInstallBanner &&
    canAskForNotifications &&
    notificationDelayElapsed &&
    !notificationDismissed &&
    !notificationEnabled &&
    notificationPermission === "default" &&
    Boolean(user) &&
    (isInstalled || hasMeaningfulAction);
  const shouldShowIOSInstallHint =
    !shouldShowInstallBanner &&
    !isInstalled &&
    !deferredPrompt &&
    isIOS &&
    installDelayElapsed &&
    !installDismissed;

  useEffect(() => {
    const mediaQuery = window.matchMedia("(display-mode: standalone)");

    const syncInstalledState = () => {
      setIsInstalled(detectInstalledState());
    };

    syncInstalledState();

    if (typeof mediaQuery.addEventListener === "function") {
      mediaQuery.addEventListener("change", syncInstalledState);
      return () => mediaQuery.removeEventListener("change", syncInstalledState);
    }

    mediaQuery.addListener(syncInstalledState);

    return () => mediaQuery.removeListener(syncInstalledState);
  }, []);

  useEffect(() => {
    const handleBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      setDeferredPrompt(event as BeforeInstallPromptEvent);
      console.info("[PWA] install prompt available");
    };

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
      setInstallDismissed(true);
      writeStoredFlag(INSTALL_DISMISSED_KEY, true);
      console.info("[PWA] install accepted");
    };

    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    window.addEventListener("appinstalled", handleAppInstalled);

    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
      window.removeEventListener("appinstalled", handleAppInstalled);
    };
  }, []);

  useEffect(() => {
    const syncNotificationPermission = () => {
      setNotificationPermission(getNotificationPermissionState());
    };

    syncNotificationPermission();
    window.addEventListener("focus", syncNotificationPermission);
    document.addEventListener("visibilitychange", syncNotificationPermission);

    return () => {
      window.removeEventListener("focus", syncNotificationPermission);
      document.removeEventListener("visibilitychange", syncNotificationPermission);
    };
  }, [isInstalled]);

  useEffect(() => {
    if (loading || user) return;

    setNotificationEnabled(false);
    writeStoredFlag(NOTIFICATION_ENABLED_KEY, false);
  }, [loading, user]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setInstallDelayElapsed(true);
    }, INSTALL_DELAY_MS);

    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!loading && user && !AUTH_ROUTES.has(location.pathname)) {
      setHasMeaningfulAction(true);
    }
  }, [loading, location.pathname, user]);

  useEffect(() => {
    if (!(isInstalled || hasMeaningfulAction)) return;

    const timer = window.setTimeout(() => {
      setNotificationDelayElapsed(true);
    }, NOTIFICATION_DELAY_MS);

    return () => window.clearTimeout(timer);
  }, [hasMeaningfulAction, isInstalled]);

  useEffect(() => {
    if (shouldShowInstallBanner && !hasShownInstallLog.current) {
      hasShownInstallLog.current = true;
      console.info("[PWA] install banner shown");
    }
  }, [shouldShowInstallBanner]);

  useEffect(() => {
    if (shouldShowNotificationBanner && !hasShownNotificationLog.current) {
      hasShownNotificationLog.current = true;
      console.info("[PWA] notification banner shown");
    }
  }, [shouldShowNotificationBanner]);

  const dismissInstall = () => {
    setInstallDismissed(true);
    writeStoredFlag(INSTALL_DISMISSED_KEY, true);
    console.info("[PWA] install dismissed");
  };

  const dismissNotifications = () => {
    setNotificationDismissed(true);
    writeStoredFlag(NOTIFICATION_DISMISSED_KEY, true);
    console.info("[PWA] notification dismissed");
  };

  const installApp = async () => {
    if (!deferredPrompt) return;

    setIsWorking(true);

    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;

      if (choice.outcome === "accepted") {
        setDeferredPrompt(null);
        setInstallDismissed(true);
        writeStoredFlag(INSTALL_DISMISSED_KEY, true);
        console.info("[PWA] install clicked and accepted");
        return;
      }

      setDeferredPrompt(null);
      setInstallDismissed(true);
      writeStoredFlag(INSTALL_DISMISSED_KEY, true);
      console.info("[PWA] install clicked and dismissed");
    } finally {
      setIsWorking(false);
    }
  };

  const enableNotifications = async () => {
    if (!canAskForNotifications) {
      toast({
        variant: "destructive",
        title: "Notifications not supported",
        description: "Push notifications are not available on this device or browser.",
      });
      return;
    }

    setIsWorking(true);
    connecting.current = true;
    setNotificationStatus("subscribing");

    try {
      // Handle both Promise-based and callback-based requestPermission (Safari compat)
      let permission: NotificationPermission;
      try {
        permission = await Notification.requestPermission();
      } catch {
        // Fallback for older callback-based API (some mobile browsers)
        permission = await new Promise<NotificationPermission>((resolve) => {
          Notification.requestPermission(resolve);
        });
      }
      setNotificationPermission(permission);

      if (permission === "denied") {
        setNotificationEnabled(false);
        setNotificationDismissed(true);
        writeStoredFlag(NOTIFICATION_ENABLED_KEY, false);
        writeStoredFlag(NOTIFICATION_DISMISSED_KEY, true);
        toast({
          variant: "destructive",
          title: "Notifications blocked",
          description: "You blocked notifications. Re-enable them from your browser's site settings.",
        });
        console.info("[PWA] notification permission denied");
        return;
      }

      if (permission !== "granted") {
        toast({
          title: "Permission not granted",
          description: "Please allow notifications when prompted to receive alerts.",
        });
        return;
      }

      const subscription = await subscribeToPush();

      if (!subscription) {
        throw new Error("Push subscription could not be completed.");
      }

      setDeviceId(subscription);
      setNotificationEnabled(true);
      setNotificationDismissed(false);
      writeStoredFlag(NOTIFICATION_ENABLED_KEY, true);
      writeStoredFlag(NOTIFICATION_DISMISSED_KEY, false);

      toast({
        title: "Notifications enabled",
        description: "This device is registered. Send a test in Settings to check delivery.",
      });

      console.info("[PWA] notification permission granted and subscription saved");
    } catch (error) {
      setDeviceId(null);
      const message = error instanceof Error ? error.message : "Subscription failed";

      toast({
        variant: "destructive",
        title: "Could not enable notifications",
        description: message,
      });
    } finally {
      setIsWorking(false);
      connecting.current = false;
      setNotificationStatus("idle");
    }
  };

  // Re-save the actual browser subscription even if the database row was lost.
  useEffect(() => {
    let active = true;
    setDeviceId(null);
    if (!user?.id || loading || notificationPermission !== "granted" || !isPushSupported()) return;
    // Local to this effect: a change of user must not wait for, or be skipped
    // because of, the previous user's check.
    let busy = false;
    let lastCheck = 0;
    const reconnect = async () => {
      if (busy || connecting.current) return;
      busy = true;
      lastCheck = Date.now();
      try {
        const id = await subscribeToPush();
        if (active) setDeviceId(id);
      } catch {
        lastCheck = 0;
        if (active) setDeviceId(null);
      } finally {
        busy = false;
      }
    };
    // An installed app can stay open for weeks, so also check when it is reopened.
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - lastCheck > 6 * 3600_000) void reconnect();
    };
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === "PUSH_RECONNECT") void reconnect();
    };
    void reconnect();
    window.addEventListener("online", reconnect);
    document.addEventListener("visibilitychange", onVisible);
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => {
      active = false;
      window.removeEventListener("online", reconnect);
      document.removeEventListener("visibilitychange", onVisible);
      navigator.serviceWorker.removeEventListener("message", onMessage);
    };
  }, [user?.id, loading, notificationPermission]);

  return (
    <PWAOnboardingContext.Provider
      value={{
        isInstalled,
        canInstall,
        shouldShowInstallBanner,
        shouldShowNotificationBanner,
        shouldShowIOSInstallHint,
        notificationPermission,
        deviceId,
        notificationStatus,
        isWorking,
        installApp,
        dismissInstall,
        enableNotifications,
        dismissNotifications,
      }}
    >
      {children}
    </PWAOnboardingContext.Provider>
  );
}

export function usePWAOnboarding() {
  const context = useContext(PWAOnboardingContext);

  if (!context) {
    throw new Error("usePWAOnboarding must be used within PWAOnboardingProvider");
  }

  return context;
}