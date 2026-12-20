const button = document.querySelector('button');
const output = document.querySelector('output');
addEventListener('message', ({ source, data }) => {
  if (source !== parent) return;
  if (data.type === 'init') button.disabled = Boolean(data.page);
  if (data.type === 'init' || data.type === 'input') output.value = String(data.input.count);
});
button.onclick = () => {
  const value = Number(output.value) + 1;
  output.value = String(value);
  parent.postMessage({ type: 'template-event', id: 'increment', value }, '*');
};
parent.postMessage({ type: 'template-ready' }, '*');
