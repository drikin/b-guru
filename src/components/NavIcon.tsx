/** 新しいデザインの線のアイコン（意味ごとに 1 つ。同じ形を別の意味に使い回さない）。 */
const P: Record<string, string> = {
  feed: "M4 11l8-7 8 7M6 9.5V20h12V9.5",
  neta: "M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z",
  script: "M8 3h8l3 3v15H5V6zM9 11h6M9 15h6",
  fav: "M12 3.5l2.6 5.3 5.8.8-4.2 4.1 1 5.8L12 16.8l-5.2 2.7 1-5.8L3.6 9.6l5.8-.8z",
  bm: "M7 3h10v18l-5-4-5 4z",
  chat: "M4 5h16v11H9l-5 4z",
  dm: "M3 6h18v12H3zM3 6l9 7 9-7",
  drinews: "M4 5h13v14H6a2 2 0 0 1-2-2zM17 9h3v8a2 2 0 0 1-2 2M7 9h7M7 13h7",
  room: "M5 21V4h14v17M3 21h18M15 12.5v.01",
  shogi: "M12 3l6 3 2 15H4L6 6z",
  game: "M7 9h10a4 4 0 0 1 4 4v1a3 3 0 0 1-5.4 1.8L14.5 14h-5l-1.1 1.8A3 3 0 0 1 3 14v-1a4 4 0 0 1 4-4zM8 11v4M6 13h4M15.5 12v.01M17.5 14v.01",
  offkai: "M5 8h10v12H5zM15 11h2a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2h-2M8.5 11v6M11.5 11v6M5 8a2.5 2.5 0 0 1 4-2 2.5 2.5 0 0 1 4 0 2 2 0 0 1 2 2",
  watch: "M3 7h18v12H3zM8 3l4 4 4-4M10 10.5v5l4-2.5z",
  bell: "M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0",
  panel: "M4 5h16v14H4zM14 5v14",
  search: "M11 4a7 7 0 1 1 0 14 7 7 0 0 1 0-14zM16 16l4 4",
  sort: "M8 5v14M8 5L5 8M8 5l3 3M16 19V5M16 19l-3-3M16 19l3-3",
  up: "M6 15l6-6 6 6",
  down: "M6 9l6 6 6-6",
  chatside: "M3 5h7v14H3zM13 6h8v9h-4l-4 3z",
  close: "M6 6l12 12M18 6L6 18",
  menu: "M4 7h16M4 12h16M4 17h16",
};

export function NavIcon({ name, size = 18 }: { name: string; size?: number }) {
  const d = P[name];
  if (!d) return null;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ display: "block", flexShrink: 0 }}>
      <path d={d} />
    </svg>
  );
}
