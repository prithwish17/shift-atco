// The signed-in Cloudflare window outlives the dashboard screen, so moving to
// another admin page and back does not need a new sign-in.
let current: Window | null = null;

export const analyticsWindow = () => current && !current.closed ? current : null;

export function openAnalyticsWindow(url: string) {
  closeAnalyticsWindow();
  current = window.open(url, "_blank", "popup,width=540,height=720");
  return current;
}

export function closeAnalyticsWindow() {
  current?.close();
  current = null;
}
