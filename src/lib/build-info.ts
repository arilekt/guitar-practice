export const APP_VERSION = process.env.NEXT_PUBLIC_APP_VERSION || "0.1.0";
export const BUILD_SHA = process.env.NEXT_PUBLIC_BUILD_SHA || "local";
export const BUILD_TIME = process.env.NEXT_PUBLIC_BUILD_TIME || "";

export function formatBuildTimeTh(iso: string): string {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return new Intl.DateTimeFormat("th-TH", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: "Asia/Bangkok",
    }).format(d);
  } catch {
    return iso;
  }
}
