interface Cargo<T> { cash: number; ore: number; stash: T[]; kills: number; stations: number; d: number }
interface Storage<T> { cash: number; ore: number; bag: T[]; kit: (T | null)[][] }
/** 纯结算：调用方仅在确认离场后一次性提交结果。 */
export function settleCargo<T>(store: Storage<T>, run: Cargo<T>, win: boolean) {
  const gain = win ? Math.floor((run.cash + run.stations * 52) * (1 + .5 * run.d)) : 0;
  const exp = win ? run.kills * 4 + run.stations * 15 : Math.floor(run.kills * 1.75);
  const losses = win ? 0 : store.kit.flat().filter(x => x != null).length;
  const next = { cash: store.cash + gain, ore: store.ore + (win ? run.ore : 0),
    bag: win ? store.bag.concat(run.stash) : store.bag.slice(), kit: store.kit.map(row => win ? row.slice() : []) };
  return { gain, exp, losses, next };
}
