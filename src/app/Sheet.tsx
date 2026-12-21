import type { ComponentChildren } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { Icon } from "./icons";

interface Props {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ComponentChildren;
  /** Shown over the sheet, still reachable while it is modal (notifications). */
  overlay?: ComponentChildren;
}

/** A modal panel: a bottom sheet on phones, a side panel on wide screens. */
export function Sheet({ open, title, onClose, children, overlay }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={dialog}
      class="sheet"
      aria-label={title}
      // The native close event also follows a close this component made because another sheet
      // was chosen; only a close of the sheet still showing is the user's.
      onClose={() => {
        if (open) onClose();
      }}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        // A tap on the backdrop (the dialog itself, outside its content) closes it.
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {open && (
        <div class="sheet-body">
          <header class="sheet-head">
            <h2>{title}</h2>
            <button type="button" class="icon-button" aria-label="Close" onClick={onClose}>
              <Icon name="close" />
            </button>
          </header>
          <div class="sheet-content">{children}</div>
        </div>
      )}
      {open && overlay}
    </dialog>
  );
}
