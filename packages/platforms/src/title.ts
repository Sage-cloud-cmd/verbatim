/** A title that fits the contract's 200 characters without splitting an emoji in half. */
export function clipTitle(title: string): string {
  const trimmed = title.trim();
  return trimmed.length <= 200 ? trimmed : trimmed.slice(0, 200).replace(/[\uD800-\uDBFF]$/, "");
}
