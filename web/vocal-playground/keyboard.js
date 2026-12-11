export function isPlaybackShortcut(event) {
  if ((event.code !== 'Space' && event.key !== ' ') || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  // Preserve editing, native pickers, note selection and link activation.
  return !event.target?.closest?.('textarea, select, input:not([type="range"]), [contenteditable]:not([contenteditable="false"]), summary, .note, a[href]');
}
