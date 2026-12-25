export function observationAge(
  capturedAt: string,
  exerciseClock: string,
): string {
  const minutes = Math.floor(
    (Date.parse(exerciseClock) - Date.parse(capturedAt)) / 60000,
  );
  if (!Number.isFinite(minutes) || minutes < 0) return "age unavailable";
  if (minutes === 0) return "less than 1 min old";
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  if (!hours) return `${minutes} min old`;
  return remainder ? `${hours} h ${remainder} min old` : `${hours} h old`;
}
