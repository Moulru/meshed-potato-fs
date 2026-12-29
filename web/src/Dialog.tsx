import { useRef, useState } from "react";
import { Layer } from "./Layer";

export type Question = {
  title: string;
  text?: string;
  input?: string; // its first value
  choices: { label: string; value: string; danger?: boolean }[]; // Enter picks the first
};
export type Answer = { value: string; input: string };

// useDialog returns a function that asks the person something. It answers null
// when they close the dialog.
export function useDialog() {
  const [open, setOpen] = useState<{ question: Question; answer: (a: Answer | null) => void } | null>(null);
  const [ask] = useState(() => (question: Question) =>
    new Promise<Answer | null>((done) => {
      setOpen({ question, answer: (a) => { setOpen(null); done(a); } });
    }));
  return { ask, dialog: open && <Dialog {...open} /> };
}

function Dialog({ question, answer }: { question: Question; answer: (a: Answer | null) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const chosen = useRef(false);
  return (
    <Layer
      label={question.title}
      className="question"
      field={input}
      keep={() => input.current !== null && input.current.value !== question.input}
      onClose={() => answer(null)}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const value = ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement).value;
          answer({ value, input: input.current?.value.trim() ?? "" });
        }}
      >
        <h2>{question.title}</h2>
        {question.text && <p>{question.text}</p>}
        {question.input !== undefined && (
          <input
            ref={input}
            defaultValue={question.input}
            required
            pattern=".*[^\s.].*"
            aria-label={question.title}
            autoComplete="off"
            enterKeyHint="done"
            onFocus={(e) => {
              if (chosen.current) return;
              chosen.current = true;
              // Typing replaces the name, but not its ending.
              const dot = question.input!.lastIndexOf(".");
              e.currentTarget.setSelectionRange(0, dot > 0 ? dot : question.input!.length);
            }}
          />
        )}
        <div className="choices">
          {question.choices.map((c, i) => (
            <button key={c.value} value={c.value} className={c.danger ? "quiet danger" : i === 0 ? "primary" : "quiet"}>{c.label}</button>
          ))}
          <button type="button" className="quiet" onClick={() => answer(null)}>취소</button>
        </div>
      </form>
    </Layer>
  );
}
