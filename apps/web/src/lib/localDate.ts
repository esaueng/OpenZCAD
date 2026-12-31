/**
 * The day `at` falls on where the person is, as YYYY-MM-DD. `toISOString()`
 * gives the UTC day, which is tomorrow's through an evening in the Americas
 * (review J12).
 */
export function localIsoDate(at: Date | number): string {
  const date = new Date(at);
  return [
    `${date.getFullYear()}`.padStart(4, '0'),
    `${date.getMonth() + 1}`.padStart(2, '0'),
    `${date.getDate()}`.padStart(2, '0')
  ].join('-');
}
