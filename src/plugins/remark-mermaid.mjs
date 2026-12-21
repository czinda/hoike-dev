// Turn ```mermaid fences into <pre class="mermaid"> so the browser renders them
// with the vendored mermaid.min.js (loaded only on pages that have a diagram).
const escape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export default function remarkMermaid() {
  return (tree) => {
    const walk = (node) => {
      if (!node.children) return;
      node.children = node.children.map((child) => {
        if (child.type === 'code' && child.lang === 'mermaid') {
          return { type: 'html', value: `<pre class="mermaid not-content">${escape(child.value)}</pre>` };
        }
        walk(child);
        return child;
      });
    };
    walk(tree);
  };
}
