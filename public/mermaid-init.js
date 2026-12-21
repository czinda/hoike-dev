// Load mermaid only on pages that contain a diagram.
const blocks = document.querySelectorAll('pre.mermaid');
if (blocks.length) {
  const script = document.createElement('script');
  script.src = '/mermaid.min.js';
  script.onload = () => {
    const dark = document.documentElement.dataset.theme !== 'light';
    window.mermaid.initialize({ startOnLoad: false, theme: dark ? 'dark' : 'default' });
    window.mermaid.run({ nodes: blocks });
  };
  document.head.append(script);
}
