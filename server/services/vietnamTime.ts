/** Format timestamps in Asia/Ho_Chi_Minh (UTC+7). */

export function toVietnamISO(date: Date = new Date()): string {
  // Use Intl to get parts in Vietnam timezone, then assemble ISO-like string with +07:00
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const parts = Object.fromEntries(
    fmt.formatToParts(date).map((p) => [p.type, p.value])
  );
  const ms = String(date.getMilliseconds()).padStart(3, "0");
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}.${ms}+07:00`;
}

export function vietnamOffsetHours(): number {
  return 7;
}
