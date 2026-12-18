/** Transient HUD text, projected in CSS pixels by the host camera. */
export type DamageHit = {
  pos: readonly number[];
  amount: number;
  crit?: boolean;
  incoming?: boolean;
  height?: number;
  color?: string;
};
type Entry = { node: HTMLElement; age: number; x: number; y: number; z: number; lane: number; };

export class DamageNumbers {
  private live: Entry[] = [];
  private serial = 0;
  private host: HTMLElement;
  constructor(host: HTMLElement) { this.host = host; }

  push(hit: DamageHit): void {
    if (!hit || !Array.isArray(hit.pos) || hit.pos.length !== 3 ||
        !hit.pos.every(Number.isFinite) || !Number.isFinite(hit.amount) || hit.amount <= 0) return;
    const [x,y,z] = hit.pos;
    const node = this.host.ownerDocument.createElement('span');
    node.className = 'aige-damage';
    node.setAttribute('aria-hidden', 'true');
    node.textContent = (hit.incoming ? '−' : '') + hit.amount + (hit.crit ? '!' : '');
    node.style.cssText = 'position:absolute;left:0;top:0;pointer-events:none;user-select:none;white-space:nowrap;display:none;' +
      'font:italic 900 ' + (hit.crit ? '27' : '21') + 'px/1 Arial,sans-serif;letter-spacing:-.04em;' +
      'text-shadow:0 2px 2px #081623,0 0 4px #07111f;-webkit-text-stroke:2.6px #16202d;paint-order:stroke fill';
    node.style.color = hit.incoming ? '#ff897c' : hit.crit ? '#ffce54' : '#fff6da';
    if (typeof hit.color === 'string') node.style.color = hit.color;
    if (this.live.length >= 48) this.live.shift()!.node.remove();
    this.host.appendChild(node);
    this.live.push({node, age:0, x, y:y+(Number.isFinite(hit.height) ? hit.height! : 1.6), z,
      lane:[1,-1,2,-2,0][this.serial++ % 5]});
  }

  advance(seconds: number): void {
    if (!(seconds > 0)) return;
    for (let i=this.live.length-1; i>=0; --i) {
      const item = this.live[i];
      item.age += seconds;
      if (item.age >= .82) {
        item.node.remove();
        this.live.splice(i,1);
      }
    }
  }

  draw(project: (x:number,y:number,z:number) => readonly number[] | null): void {
    if (!this.live.length) return;
    const w = this.host.clientWidth, h = this.host.clientHeight;
    for (const {node,age,x,y,z,lane} of this.live) {
      const p = project(x,y,z);
      if (!p || !(p[0]>=0 && p[0]<=w && p[1]>=0 && p[1]<=h)) {
        node.style.display = 'none';
        continue;
      }
      const t = age/.82;
      const scale = 1 + .32*Math.sin(Math.min(1,t*4)*Math.PI);
      const left = Math.max(25,Math.min(w-25,p[0]+lane*(23+12*t)));
      const top = Math.max(16,p[1]-12-14*Math.abs(lane)-60*t*(2-t));
      node.style.display = '';
      node.style.transform = 'translate('+left.toFixed(1)+'px,'+top.toFixed(1)+'px) translate(-50%,-50%) scale('+scale.toFixed(2)+')';
      node.style.opacity = String(Math.min(1,(1-t)*3.5));
    }
  }

  clear(): void {
    for (const item of this.live) item.node.remove();
    this.live.length = this.serial = 0;
  }
}
