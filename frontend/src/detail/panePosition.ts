/** 分栏百分比以grid内容盒为基准；指针跟随的是手柄中心，不是它的左沿。
 * 把外层padding和半个手柄宽度算进去，否则拖动始终偏8～10px。
 */
export function panePercentAt(
  clientX: number,
  contentLeft: number,
  contentWidth: number,
  handleWidth: number,
): number | null {
  if (![clientX, contentLeft, contentWidth, handleWidth].every(Number.isFinite) || contentWidth <= 0) {
    return null;
  }
  return ((clientX - contentLeft - handleWidth / 2) / contentWidth) * 100;
}
