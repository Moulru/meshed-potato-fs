// All icons share one grid and one line.
const paths = {
  folder: "M3 7a2 2 0 0 1 2-2h4.2l2 2.5H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  file: "M6 3.500h8l4.500 4.500v11a1.500 1.500 0 0 1-1.500 1.500H6A1.500 1.500 0 0 1 4.500 19V5A1.500 1.500 0 0 1 6 3.500zM14 3.500V8h4.500",
  text: "M6 3.500h8l4.500 4.500v11a1.500 1.500 0 0 1-1.500 1.500H6A1.500 1.500 0 0 1 4.500 19V5A1.500 1.500 0 0 1 6 3.500zM8.500 12h6.500M8.500 16h4.500",
  video: "M5.500 5h13A2.500 2.500 0 0 1 21 7.500v9a2.500 2.500 0 0 1-2.500 2.500h-13A2.500 2.500 0 0 1 3 16.500v-9A2.500 2.500 0 0 1 5.500 5zM10.500 9.500v5l4-2.500z",
  image: "M5.500 4.500h13A2.500 2.500 0 0 1 21 7v10a2.500 2.500 0 0 1-2.500 2.500h-13A2.500 2.500 0 0 1 3 17V7a2.500 2.500 0 0 1 2.500-2.500zM8.500 8a1.500 1.500 0 1 0 0 3 1.500 1.500 0 0 0 0-3zM4 17l5-4.500 3 2.500 3.500-4 5 5",
  audio: "M9 17.500V6l10-2v11.500M6.500 15a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5zM16.500 13a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5z",
  archive: "M4 4.500h16V9H4zM5.500 9v9A1.500 1.500 0 0 0 7 19.500h10a1.500 1.500 0 0 0 1.500-1.500V9M10 13h4",
  settings: "M4 7h9M17 7h3M4 17h3M11 17h9M15 5a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM9 15a2 2 0 1 0 0 4 2 2 0 0 0 0-4z",
  search: "M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM20 20l-4.500-4.500",
  add: "M12 5.500v13M5.500 12h13",
  upload: "M12 15.500V4.500M7.500 9 12 4.500 16.500 9M5 19.500h14",
  download: "M12 4.500v11M7.500 11l4.500 4.500 4.500-4.500M5 19.500h14",
  open: "M8 5.500v13L18.500 12z",
  other: "M13.500 4.500h6v6M19.500 4.500 11 13M17.500 14v4a1.500 1.500 0 0 1-1.500 1.500H6A1.500 1.500 0 0 1 4.500 18V8A1.500 1.500 0 0 1 6 6.500h4",
  link: "M10 14a4 4 0 0 0 5.700 0l3-3A4 4 0 0 0 13 5.300l-1 1M14 10a4 4 0 0 0-5.700 0l-3 3A4 4 0 0 0 11 18.700l1-1",
  more: "M5.500 12h.01M12 12h.01M18.500 12h.01",
  copy: "M10.500 8.500h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM15.500 5.500a1 1 0 0 0-1-1h-8a2 2 0 0 0-2 2v8a1 1 0 0 0 1 1",
  cut: "M6.500 15a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5zM17.500 15a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5zM8 15.500 16.500 4M16 15.500 7.500 4",
  paste: "M9 5H7a1.500 1.500 0 0 0-1.500 1.500V18A1.500 1.500 0 0 0 7 19.500h10a1.500 1.500 0 0 0 1.500-1.500V6.500A1.500 1.500 0 0 0 17 5h-2M9 3.500h6v3H9z",
  rename: "M5 19l.8-3.800L15.500 5.500l3 3L8.800 18.200zM13.500 7.500l3 3",
  trash: "M4.500 7h15M9.500 7V4.500h5V7M6.500 7l.8 12.500h9.400L17.500 7",
  close: "M6.500 6.500l11 11M17.500 6.500l-11 11",
  back: "M14.500 5.500 8 12l6.500 6.500",
  check: "M5.500 12.500l4.500 4.500 8.500-10",
  computer: "M5 4.500h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2zM8.500 20h7",
};
export type IconName = keyof typeof paths;

export const Icon = ({ name, className = "" }: { name: IconName; className?: string }) => (
  <svg className={`icon ${className}`} viewBox="0 0 24 24" aria-hidden>
    <path d={paths[name]} strokeWidth={name === "more" ? 2.6 : undefined} />
  </svg>
);

const kinds: [IconName, RegExp][] = [
  ["video", /\.(mp4|m4v|mkv|webm|mov|avi|wmv|flv|ts|m2ts|mpe?g|3gp|ogv)$/i],
  ["audio", /\.(mp3|m4a|aac|flac|wav|ogg|opus|wma)$/i],
  ["image", /\.(jpe?g|png|gif|webp|heic|avif|bmp|svg|tiff?|psd|raw|dng)$/i],
  ["archive", /\.(zip|7z|rar|tar|gz|iso)$/i],
  ["text", /\.(txt|md|pdf|docx?|xlsx?|pptx?|hwpx?|csv|srt|ass|smi|vtt|json|log)$/i],
];
export const kindOf = (name: string): IconName => kinds.find(([, k]) => k.test(name))?.[0] ?? "file";
export const isMedia = (name: string) => ["video", "audio"].includes(kindOf(name));

// The reels turn while something is on its way.
export const Tape = ({ turning }: { turning: boolean }) => (
  <svg className={turning ? "tape-icon turning" : "tape-icon"} viewBox="0 0 40 20" aria-hidden>
    <rect x="1" y="1" width="38" height="18" rx="5" />
    <path className="tape-line" d="M12 15h16" />
    {[12, 28].map((x) => (
      <g key={x}>
        <circle cx={x} cy="9" r="4.500" />
        <path d={`M${x} 9V4.500M${x} 9l3.900 2.250M${x} 9l-3.900 2.250`} />
      </g>
    ))}
  </svg>
);
