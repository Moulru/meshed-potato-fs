import { useEffect } from "react";
import { Icon } from "./icons";
import { createStore } from "./store";

const store = createStore<{ text: string; error: boolean } | null>(null);
export const toast = (text: string, error = false) => store.set({ text, error });
export const clearToast = () => store.get() && store.set(null);

export function Toast() {
  const now = store.use();
  useEffect(() => {
    if (!now) return;
    const timer = setTimeout(clearToast, now.error ? 10_000 : 3_000);
    return () => clearTimeout(timer);
  }, [now]);
  return (
    <div className="toasts" role={now?.error ? "alert" : "status"}>
      {now && (
        <p className={now.error ? "toast error" : "toast"}>
          {now.text}
          <button className="only" aria-label="닫기" onClick={clearToast}><Icon name="close" /></button>
        </p>
      )}
    </div>
  );
}
