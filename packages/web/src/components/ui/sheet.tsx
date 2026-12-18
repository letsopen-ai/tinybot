import type { ReactNode } from "react";
import { Dialog, Modal, ModalOverlay } from "react-aria-components";
import { cn } from "@/lib/utils";

export interface SheetProps {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  children: ReactNode;
  className?: string;
  /** Mobile bottom-sheet presentation on phones; dialog on desktop. */
  bottomSheet?: boolean;
}

/**
 * shadcn/ui-style overlay built on React Aria's Modal + Dialog. On phones the
 * `bottomSheet` variant presents the same React Aria dialog as a bottom sheet.
 */
export function Sheet({
  isOpen,
  onOpenChange,
  children,
  className,
  bottomSheet = true,
}: SheetProps) {
  return (
    <ModalOverlay
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      isDismissable
      className="modalOverlay"
    >
      <Modal className={cn("appModal", bottomSheet && "bottomSheet", className)}>
        <Dialog aria-labelledby="modal-title" className="dialog">
          {children}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
