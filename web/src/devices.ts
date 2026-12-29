import { useEffect, useState } from "react";
import type { Address, Folder, Job, Member, Node } from "./api";

// "stopped" means the computer is on, but the program doesn't answer there.
export type Status = "on" | "off" | "stopped";
export type Device = { host: string; url: string; name: string; os: string; status: Status; folders: Folder[]; jobs: Job[] };
export type SharedAddress = Address & { from: string }; // the computer to ask
type Saved = Omit<Device, "status" | "jobs">;

const computers = ["windows", "macos", "darwin", "linux"];
// The names that the shared address gets in Tailscale. It isn't a computer.
const sharedName = /^files(-\d+)?\./i;
const storageKey = "devices";
const silence = 35_000; // two missed beats
const firstRetry = 2_000;
const lastRetry = 30_000;

// Link holds one connection to one computer, which stays open. The computer
// reports changes on it, so nothing has to be asked again and again.
class Link {
  node: Node | null = null;
  jobs: Job[] = [];
  address: Address | null = null;
  tried = false;
  private source: EventSource | null = null;
  private timer = 0;
  private wait = firstRetry;

  constructor(
    readonly url: string,
    private onNetwork: (m: Member[]) => void,
    private onChange: () => void,
  ) {}

  open() {
    if (this.source) return;
    clearTimeout(this.timer);
    const source = new EventSource(this.url + "/api/events");
    this.source = source;
    this.expect(8_000);
    source.addEventListener("node", (e) => {
      this.node = JSON.parse(e.data);
      this.tried = true;
      this.wait = firstRetry;
      this.expect(silence);
      this.onChange();
    });
    source.addEventListener("jobs", (e) => {
      this.jobs = JSON.parse(e.data);
      this.onChange();
    });
    source.addEventListener("address", (e) => {
      this.address = JSON.parse(e.data);
      this.onChange();
    });
    source.addEventListener("network", (e) => {
      this.expect(silence);
      this.onNetwork(JSON.parse(e.data));
    });
    source.addEventListener("beat", () => this.expect(silence));
    source.onerror = () => this.fail();
  }

  // A sleeping computer doesn't say goodbye, it just goes quiet.
  private expect(ms: number) {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.fail(), ms);
  }

  private fail() {
    this.close();
    this.tried = true;
    this.timer = window.setTimeout(() => this.open(), this.wait);
    this.wait = Math.min(this.wait * 2, lastRetry);
    this.onChange();
  }

  retryNow() {
    this.wait = firstRetry;
    if (!this.source) this.open();
  }

  close() {
    clearTimeout(this.timer);
    this.source?.close();
    this.source = null;
    this.node = null;
  }
}

function load(): Saved[] {
  try {
    return JSON.parse(localStorage.getItem(storageKey) ?? "[]");
  } catch {
    return [];
  }
}

// useDevices keeps an up-to-date list of the owner's computers.
export function useDevices() {
  const [devices, setDevices] = useState<Device[]>([]);
  const [address, setAddress] = useState<SharedAddress | null>(null);
  const [owner, setOwner] = useState("");
  const [state, setState] = useState<"loading" | "ready" | "lost">("loading");

  useEffect(() => {
    const saved = new Map(load().map((d) => [d.host, d]));
    const links = new Map<string, Link>();
    let members: Member[] = [];
    let stored = "";

    function connect(url: string) {
      if (links.has(url)) return;
      const link = new Link(url, onNetwork, update);
      links.set(url, link);
      link.open();
    }

    function onNetwork(now: Member[]) {
      for (const m of now) {
        const wasOnline = members.find((o) => o.host === m.host)?.online;
        if (!m.online || !computers.includes(m.os.toLowerCase())) continue;
        connect(m.url);
        if (!wasOnline) links.get(m.url)?.retryNow(); // it just woke up
      }
      members = now;
      update();
    }

    function update() {
      const all = [...links.values()];
      const anyOn = all.some((l) => l.node);
      const hosts = new Set([...saved.keys(), ...members.map((m) => m.host)]);
      const next: Device[] = [];
      for (const host of hosts) {
        const member = members.find((m) => m.host === host);
        // A computer that left the tailnet is gone for good.
        if (anyOn && members.length > 0 && !member) {
          saved.delete(host);
          continue;
        }
        const old = saved.get(host);
        const url = member?.url ?? old!.url;
        const link = links.get(url);
        if (link?.node) {
          const { name, os, folders } = link.node;
          const d = { host, url, name, os, folders };
          saved.set(host, d);
          next.push({ ...d, status: "on", jobs: link.jobs });
        } else if (old || (link?.tried && member?.online && !sharedName.test(host))) {
          const d = old ?? { host, url, name: host.split(".")[0], os: member!.os, folders: [] };
          next.push({ ...d, status: anyOn && member?.online ? "stopped" : "off", jobs: [] });
        }
      }
      const text = JSON.stringify([...saved.values()]);
      if (text !== stored) localStorage.setItem(storageKey, (stored = text)); // progress comes often
      setDevices(next.sort((a, b) => a.name.localeCompare(b.name, "ko")));
      const known = all.filter((l) => l.node && l.address);
      // The computer that is asked for the address knows most about it.
      const best = known.find((l) => l.address!.state !== "off") ?? known.find((l) => l.address!.problem) ?? known[0];
      const shared = best ? { ...best.address!, from: best.url } : null;
      setAddress((old) => (JSON.stringify(old) === JSON.stringify(shared) ? old : shared));
      setOwner(all.find((l) => l.node?.owner)?.node?.owner ?? "");
      setState(anyOn ? "ready" : all.every((l) => l.tried) ? "lost" : "loading");
    }

    // The computer that served this page may be off by now, so try all of them.
    connect(location.origin);
    for (const d of saved.values()) connect(d.url);
    update();

    // Phones cut connections of pages in the background.
    const wake = () => {
      if (document.visibilityState === "visible") links.forEach((l) => l.retryNow());
    };
    document.addEventListener("visibilitychange", wake);
    addEventListener("online", wake);
    return () => {
      document.removeEventListener("visibilitychange", wake);
      removeEventListener("online", wake);
      links.forEach((l) => l.close());
    };
  }, []);

  return { devices, state, address, owner };
}
