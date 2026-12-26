/** Dialogs, side panels, confirmations and toasts, put together from shadcn/ui's. */
import * as React from 'react';
import {CheckCircle2, X, XCircle} from 'lucide-react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {Button} from '@/components/ui/button';
import {
  Dialog as DialogRoot,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import {cn} from '../lib/utils';

type PanelProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  children?: React.ReactNode;
  footer?: React.ReactNode;
};
const described = (description: React.ReactNode) => (description ? {} : {'aria-describedby': undefined});
const closeButton = (
  <Button variant="ghost" size="icon-sm" className="-my-1 -mr-1.5" aria-label="Close">
    <X aria-hidden />
  </Button>
);

/** A centred window for a short task, such as adding a provider. Its title and buttons stay while its middle scrolls. */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  className,
}: PanelProps & {className?: string}) {
  return (
    <DialogRoot open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className={cn('flex max-h-[min(90dvh,760px)] flex-col gap-0 rounded-xl p-0', className)}
        {...described(description)}
      >
        <DialogHeader className="flex-row items-start justify-between gap-4 px-5 pt-5 pb-3 text-left">
          <div className="min-w-0 space-y-1.5">
            <DialogTitle className="text-base leading-snug break-words">{title}</DialogTitle>
            {description && <DialogDescription>{description}</DialogDescription>}
          </div>
          <DialogClose asChild>{closeButton}</DialogClose>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-1 pb-5">{children}</div>
        {footer && (
          <DialogFooter className="flex-row flex-wrap justify-end rounded-b-xl border-t bg-muted/40 px-5 py-3">
            {footer}
          </DialogFooter>
        )}
      </DialogContent>
    </DialogRoot>
  );
}

/** A panel that slides in from the right to show one item without leaving the list. */
export function Drawer({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  actions,
  wide,
}: PanelProps & {
  /** Buttons at the top, beside Close, such as Save and Discard for an edit. */
  actions?: React.ReactNode;
  wide?: boolean;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        showCloseButton={false}
        className={cn(
          'w-full gap-0 outline-none data-[state=closed]:duration-200 data-[state=open]:duration-200',
          wide ? 'sm:max-w-3xl' : 'sm:max-w-xl',
        )}
        {...described(description)}
      >
        <SheetHeader className="flex-row items-start justify-between gap-4 border-b px-5 py-4">
          <div className="min-w-0 space-y-1">
            <SheetTitle className="text-base leading-snug break-words">{title}</SheetTitle>
            {description && <SheetDescription>{description}</SheetDescription>}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {actions}
            <SheetClose asChild>{closeButton}</SheetClose>
          </div>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && <SheetFooter className="mt-0 flex-row flex-wrap border-t px-5 py-3">{footer}</SheetFooter>}
      </SheetContent>
    </Sheet>
  );
}

type ConfirmOptions = {title: string; body?: React.ReactNode; confirm?: string; danger?: boolean};
type Toast = {id: number; text: string; tone: 'good' | 'bad'};
type Feedback = {
  toast: (text: string, tone?: 'good' | 'bad') => void;
  confirm: (options: ConfirmOptions) => Promise<boolean>;
};
const FeedbackContext = React.createContext<Feedback>({toast: () => {}, confirm: async () => false});

/** Toasts and confirmation dialogs for the whole app. */
export function FeedbackProvider({children}: {children: React.ReactNode}) {
  const [toasts, setToasts] = React.useState<Toast[]>([]);
  // The last question stays while its window closes, so its words don't vanish first.
  const [question, setQuestion] = React.useState<(ConfirmOptions & {resolve: (ok: boolean) => void}) | null>(null);
  const [asking, setAsking] = React.useState(false);
  const counter = React.useRef(0);
  const value = React.useMemo<Feedback>(
    () => ({
      toast: (text, tone = 'good') => {
        const id = ++counter.current;
        // The same words again stand once, for as long as the last one.
        setToasts(current => [...current.filter(toast => toast.text !== text).slice(-2), {id, text, tone}]);
        setTimeout(() => setToasts(current => current.filter(toast => toast.id !== id)), tone === 'bad' ? 8000 : 4000);
      },
      confirm: options =>
        new Promise<boolean>(resolve => {
          setQuestion({...options, resolve});
          setAsking(true);
        }),
    }),
    [],
  );
  const close = (ok: boolean) => {
    question?.resolve(ok);
    setAsking(false);
  };
  return (
    <FeedbackContext.Provider value={value}>
      {children}
      <AlertDialog open={asking} onOpenChange={open => !open && close(false)}>
        <AlertDialogContent className="flex max-h-[min(90dvh,760px)] flex-col" {...described(question?.body)}>
          <AlertDialogHeader className="flex min-h-0 flex-col items-start text-left">
            <AlertDialogTitle className="text-base">{question?.title}</AlertDialogTitle>
            {question?.body && (
              <AlertDialogDescription asChild className="min-h-0 w-full overflow-y-auto">
                <div>{question.body}</div>
              </AlertDialogDescription>
            )}
          </AlertDialogHeader>
          <AlertDialogFooter className="flex-row justify-end">
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant={question?.danger ? 'destructive' : 'default'} onClick={() => close(true)}>
              {question?.confirm ?? 'Continue'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <div
        aria-live="polite"
        className="pointer-events-none fixed top-4 right-4 left-4 z-[60] flex flex-col items-end gap-2 sm:left-auto"
      >
        {toasts.map(toast => (
          <div
            key={toast.id}
            role={toast.tone === 'bad' ? 'alert' : 'status'}
            className="pointer-events-auto flex w-full max-w-sm animate-in items-start gap-2 rounded-lg border bg-popover px-4 py-3 text-sm text-popover-foreground shadow-lg fade-in-0 slide-in-from-top-2"
          >
            {toast.tone === 'bad' ? (
              <XCircle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
            ) : (
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
            )}
            <span className="min-w-0 flex-1">{toast.text}</span>
          </div>
        ))}
      </div>
    </FeedbackContext.Provider>
  );
}

export const useFeedback = () => React.useContext(FeedbackContext);
