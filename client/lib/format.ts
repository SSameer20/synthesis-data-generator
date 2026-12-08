export const formatDuration = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

export const formatTime = (time: string) => new Date(time).toLocaleString("en", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
