export type Place = { device: string; folder: string; path: string };

// Spot is a place together with the address of its computer.
export type Spot = Place & { url: string };

// Picked is what is being copied, moved or dragged.
export type Picked = { spot: Spot; names: string[] };

// The place lives in the address, so back, forward and reload work.
export function readPlace(): Place | null {
  const q = new URLSearchParams(location.hash.slice(1));
  const device = q.get("device");
  const folder = q.get("folder");
  return device && folder ? { device, folder, path: q.get("path") ?? "" } : null;
}

export const hashOf = ({ device, folder, path }: Place) => "#" + new URLSearchParams({ device, folder, path });
export const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
export const samePlace = (a: Place, b: Place) => hashOf(a) === hashOf(b);

const key = (name: string) => name.normalize("NFC").toLowerCase();

// Names tells which names are taken, the way Windows and Macs compare them.
export class Names {
  private taken: Set<string>;
  constructor(names: Iterable<string>) {
    this.taken = new Set([...names].map(key));
  }
  has = (name: string) => this.taken.has(key(name));
  // free returns the name, or "name (1)" and so on, and takes it.
  free(name: string): string {
    const dot = name.lastIndexOf(".");
    const [base, end] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
    let out = name;
    for (let i = 1; this.has(out); i++) out = `${base} (${i})${end}`;
    this.taken.add(key(out));
    return out;
  }
}
