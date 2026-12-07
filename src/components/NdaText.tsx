/** The playtest NDA as written in admin: "- " starts a bullet, a line ending in ":" is a heading. */
export default function NdaText({ text }: { text: string }) {
  const blocks: (string | string[])[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const last = blocks[blocks.length - 1];
    if (!line.startsWith('- ')) blocks.push(line);
    else if (Array.isArray(last)) last.push(line.slice(2));
    else blocks.push([line.slice(2)]);
  }
  return (
    <div className="space-y-2 leading-relaxed text-fg-2">
      {blocks.map((block, i) =>
        Array.isArray(block) ? (
          <ul key={i} className="list-disc space-y-1 pl-5">
            {block.map((item, j) => (
              <li key={j}>{item}</li>
            ))}
          </ul>
        ) : block.endsWith(':') ? (
          <h3 key={i} className="pt-2 font-semibold text-fg">
            {block.slice(0, -1)}
          </h3>
        ) : (
          <p key={i}>{block}</p>
        ),
      )}
    </div>
  );
}
