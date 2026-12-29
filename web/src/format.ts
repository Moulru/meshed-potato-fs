const number = new Intl.NumberFormat("ko", { maximumFractionDigits: 1 });
const date = new Intl.DateTimeFormat("ko", { dateStyle: "medium", timeStyle: "short" });

export function size(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (bytes >= 1024 && i < units.length - 1) {
    bytes /= 1024;
    i++;
  }
  return `${number.format(bytes)} ${units[i]}`;
}

export const dateTime = (iso: string) => date.format(new Date(iso));

export function duration(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))}초`;
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes}분` : `${Math.floor(minutes / 60)}시간 ${minutes % 60}분`;
}
