/** Time left until `iso`, in minutes rounded up: "2 h 14 min", "14 min"; "0 min" once it has passed. */
export function formatTimeUntil(iso: string, now: Date = new Date()): string {
  const minutes = Math.max(0, Math.ceil((new Date(iso).getTime() - now.getTime()) / 60_000));
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}
