export type ViewerShortcut = 'fit' | 'fill' | 'actual' | 'pip' | 'fullscreen' | 'control' | 'exit-fullscreen';

export function viewerShortcut(event: {
  code: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  field?: boolean;
  canvas?: boolean;
  control?: boolean;
}): ViewerShortcut | null;
