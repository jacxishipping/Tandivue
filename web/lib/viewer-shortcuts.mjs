export function viewerShortcut({code, ctrlKey = false, metaKey = false, altKey = false, field = false, canvas = false, control = false}) {
 if (ctrlKey || metaKey || altKey || field) return null;
 if (canvas && control) return null;
 switch (code) {
  case 'Digit1': return 'fit';
  case 'Digit2': return 'fill';
  case 'Digit3': return 'actual';
  case 'KeyP': return 'pip';
  case 'KeyF': return 'fullscreen';
  case 'KeyC': return 'control';
  case 'Escape': return 'exit-fullscreen';
  default: return null;
 }
}
