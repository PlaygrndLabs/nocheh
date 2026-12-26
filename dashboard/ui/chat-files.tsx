/**
 * What came with a message of a chat (chat.tsx, ADR-0524): pictures, which open over the page, voice messages and other
 * sounds, videos, and any other file by its name. A picture is read once it comes into sight, a video when it is asked
 * for.
 */
import * as React from 'react';
import {ChevronLeft, ChevronRight, Download, FileText, Film, Image, Music, Pause, Play, X} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Dialog, DialogClose, DialogContent, DialogTitle} from '@/components/ui/dialog';
import {Spinner} from '@/components/ui/spinner';
import type {TaskMessageFile} from '../../src/task-messages-wire';
import {fileWord, lengthText, sizeText} from '../lib/chat';
import {cn} from '../lib/utils';

type Files = {
  /** A file's bytes as an address that the page can show. */
  address: (file: TaskMessageFile) => Promise<string>;
  /** Saves it on the device, where the page can. */
  save?: ((file: TaskMessageFile) => void) | undefined;
  /** Opens a picture over the page. */
  show: (file: TaskMessageFile) => void;
};
const FilesContext = React.createContext<Files>({address: () => Promise.reject(), show: () => {}});
const useFiles = () => React.useContext(FilesContext);

export const isPicture = (file: TaskMessageFile) => file.media === 'image' && file.ready;

/** Reads each file of a chat once, keeps it for as long as the chat is open, and shows its pictures over the page. */
export function ChatFiles({
  pictures,
  read,
  save,
  children,
}: {
  /** The chat's pictures, in their order. */
  pictures: TaskMessageFile[];
  read: (file: TaskMessageFile) => Promise<Blob>;
  save?: ((file: TaskMessageFile) => void) | undefined;
  children: React.ReactNode;
}) {
  const [shown, setShown] = React.useState<string | null>(null);
  const opener = React.useRef<Element | null>(null);
  const kept = React.useRef(new Map<string, Promise<string>>());
  const reader = React.useRef(read);
  reader.current = read;
  React.useEffect(() => {
    const all = kept.current;
    return () => {
      for (const address of all.values()) void address.then(URL.revokeObjectURL, () => {});
      all.clear();
    };
  }, []);
  const address = React.useCallback((file: TaskMessageFile) => {
    const found = kept.current.get(file.id) ?? reader.current(file).then(bytes => URL.createObjectURL(bytes));
    kept.current.set(file.id, found);
    // One that did not come is asked for again.
    found.catch(() => kept.current.delete(file.id));
    return found;
  }, []);
  const files = React.useMemo(() => {
    const show = (file: TaskMessageFile) => {
      opener.current = document.activeElement;
      setShown(file.id);
    };
    return {address, save, show};
  }, [address, save]);
  return (
    <FilesContext.Provider value={files}>
      {children}
      <PictureViewer
        pictures={pictures}
        shown={shown}
        onShow={setShown}
        onClosed={() => opener.current instanceof HTMLElement && opener.current.focus({preventScroll: true})}
      />
    </FilesContext.Provider>
  );
}

/** A file's address once it is `wanted`; one that did not come has `failed`, until `again` asks for it once more. */
function useAddress(file: TaskMessageFile, wanted: boolean) {
  const {address} = useFiles();
  const [found, setFound] = React.useState<string | null>(null);
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => {
    if (!wanted || failed) return;
    let here = true;
    address(file).then(
      value => here && setFound(value),
      () => here && setFailed(true),
    );
    return () => {
      here = false;
    };
  }, [address, file.id, wanted, failed]);
  return {address: found, failed, again: () => setFailed(false)};
}

/** Whether this part of the page has come into sight yet. */
function useSeen<T extends Element>(): [React.RefObject<T | null>, boolean] {
  const part = React.useRef<T>(null);
  const [seen, setSeen] = React.useState(false);
  React.useEffect(() => {
    if (seen || !part.current) return;
    const watch = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setSeen(true);
    });
    watch.observe(part.current);
    return () => watch.disconnect();
  }, [seen]);
  return [part, seen];
}

/** The files of one message: its pictures together, then the others. */
export function MessageFiles({files}: {files: TaskMessageFile[]}) {
  const pictures = files.filter(isPicture);
  return (
    <>
      {pictures.length === 1 && <Picture file={pictures[0]!} />}
      {pictures.length > 1 && (
        // The last row is as wide as the others, also with fewer pictures in it.
        <div className="flex w-80 max-w-full flex-wrap gap-1">
          {pictures.map(file => (
            <Picture key={file.id} file={file} cell={pictures.length > 4 ? 'h-26 basis-1/4' : 'h-36 basis-2/5'} />
          ))}
        </div>
      )}
      {files
        .filter(file => !isPicture(file))
        .map(file =>
          !file.ready ? (
            <FileRow key={file.id} file={file} note="not saved in Nocheh" />
          ) : file.media === 'audio' ? (
            <Sound key={file.id} file={file} />
          ) : file.media === 'video' ? (
            <Video key={file.id} file={file} />
          ) : (
            <FileRow key={file.id} file={file} />
          ),
        )}
    </>
  );
}

/** The size a picture or video takes: its own, up to a part of the screen. Known before it comes, so nothing moves. */
const sizeOf = ({width, height}: TaskMessageFile): React.CSSProperties | undefined =>
  width && height
    ? {width: Math.round(Math.min(width, (320 * width) / height)), aspectRatio: `${width} / ${height}`}
    : undefined;

/** A picture; one of several fills its `cell`, which cuts what does not fit. */
function Picture({file, cell}: {file: TaskMessageFile; cell?: string}) {
  const {show} = useFiles();
  const [box, seen] = useSeen<HTMLButtonElement>();
  const {address, failed, again} = useAddress(file, seen);
  const [broken, setBroken] = React.useState(false);
  if (broken) return <FileRow file={file} note="can’t be shown here" />;
  const size = cell ? undefined : sizeOf(file);
  return (
    <button
      ref={box}
      type="button"
      style={size}
      aria-label={failed ? 'Load the photo again' : 'Open the photo'}
      onClick={() => (failed ? again() : show(file))}
      className={cn(
        'block max-w-full overflow-hidden rounded-lg bg-muted text-xs text-muted-foreground',
        cell && 'grow ' + cell,
        !address && !size && !cell && 'h-40 w-56',
        !address && !failed && 'animate-pulse',
      )}
    >
      {address ? (
        <img
          src={address}
          alt=""
          onError={() => setBroken(true)}
          className={size || cell ? 'size-full object-cover' : 'max-h-80 max-w-full'}
        />
      ) : (
        failed && 'Couldn’t load. Tap to try again.'
      )}
    </button>
  );
}

/** The sound or video that plays. Another one that starts stops it. */
let playing: HTMLMediaElement | null = null;
function plays(media: HTMLMediaElement) {
  if (playing !== media) playing?.pause();
  playing = media;
}

/** A voice message or another sound: play and pause, where it is, and how long it takes. */
function Sound({file}: {file: TaskMessageFile}) {
  const [box, seen] = useSeen<HTMLDivElement>();
  const [asked, setAsked] = React.useState(false);
  // A phone plays only what the tap itself starts, so a short one is there before it is tapped.
  const {address, failed, again} = useAddress(file, asked || (seen && (file.size ?? 0) < 2e6));
  const sound = React.useRef<HTMLAudioElement>(null);
  const [on, setOn] = React.useState(false);
  const [at, setAt] = React.useState(0);
  const [length, setLength] = React.useState(file.seconds ?? 0);
  const [broken, setBroken] = React.useState(false);
  // One tapped before it was there starts now, or with the next tap where the phone wants that.
  React.useEffect(() => {
    if (asked && address) void sound.current?.play().catch(() => {});
  }, [asked, address]);
  if (broken) return <FileRow file={file} note="can’t be played here" />;
  const press = () => {
    if (failed) again();
    if (!sound.current) setAsked(true);
    else if (on) sound.current.pause();
    else void sound.current.play().catch(() => {});
  };
  const what = file.name ?? fileWord(file).toLowerCase();
  return (
    <div ref={box} className="flex w-60 max-w-full items-center gap-2.5">
      <Button
        variant="ghost"
        size="icon"
        className="rounded-full bg-info/15 text-info hover:bg-info/25 hover:text-info dark:hover:bg-info/25"
        aria-label={(on ? 'Pause ' : 'Play ') + what}
        onClick={press}
      >
        {asked && !address && !failed ? <Spinner /> : on ? <Pause aria-hidden /> : <Play aria-hidden />}
      </Button>
      <div className="min-w-0 flex-1 text-xs text-muted-foreground">
        {file.name && (
          <p dir="auto" className="truncate text-sm text-foreground">
            {file.name}
          </p>
        )}
        <input
          type="range"
          className="block h-4 w-full accent-info"
          aria-label={'Where in ' + what}
          aria-valuetext={lengthText(at)}
          min={0}
          max={length}
          step={0.1}
          value={Math.min(at, length)}
          disabled={!address}
          onChange={event => {
            if (sound.current) sound.current.currentTime = Number(event.target.value);
          }}
        />
        <p className="tabular-nums">
          {failed
            ? 'Couldn’t load. Tap play to try again.'
            : (on || at ? lengthText(at) + ' of ' : '') + lengthText(length)}
        </p>
      </div>
      {address && (
        <audio
          ref={sound}
          src={address}
          preload="metadata"
          onPlay={event => {
            plays(event.currentTarget);
            setOn(true);
          }}
          onPause={() => setOn(false)}
          onTimeUpdate={event => setAt(event.currentTarget.currentTime)}
          onLoadedMetadata={event => {
            if (Number.isFinite(event.currentTarget.duration)) setLength(event.currentTarget.duration);
          }}
          onEnded={() => setAt(0)}
          onError={() => setBroken(true)}
        />
      )}
    </div>
  );
}

/** A video: how long and how large it is, and the video itself once it is asked for. */
function Video({file}: {file: TaskMessageFile}) {
  const [asked, setAsked] = React.useState(false);
  const {address, failed, again} = useAddress(file, asked);
  const [broken, setBroken] = React.useState(false);
  if (broken) return <FileRow file={file} note="can’t be played here" />;
  const size = sizeOf(file);
  if (address)
    return (
      <video
        controls
        autoPlay
        playsInline
        src={address}
        style={size}
        className="block max-h-80 max-w-full rounded-lg"
        onPlay={event => plays(event.currentTarget)}
        onError={() => setBroken(true)}
      />
    );
  return (
    <button
      type="button"
      style={size}
      aria-label="Play the video"
      onClick={() => {
        if (failed) again();
        setAsked(true);
      }}
      className={cn('dark relative block max-w-full rounded-lg bg-background text-foreground', !size && 'h-40 w-56')}
    >
      <span className="absolute inset-0 m-auto grid size-11 place-items-center rounded-full bg-muted">
        {asked && !failed ? <Spinner /> : <Play className="size-5" aria-hidden />}
      </span>
      <span className="absolute bottom-1.5 left-2.5 text-xs">
        {failed ? 'Couldn’t load. Tap to try again.' : details(file)}
      </span>
    </button>
  );
}

const details = ({seconds, size}: TaskMessageFile, note?: string) =>
  [seconds && lengthText(seconds), size && sizeText(size), note].filter(Boolean).join(' · ');
const icons = {image: Image, video: Film, audio: Music};

/** A file by its name, for one that a page does not show. */
function FileRow({file, note}: {file: TaskMessageFile; note?: string}) {
  const {save} = useFiles();
  const Icon = file.media ? icons[file.media] : FileText;
  const name = file.name ?? fileWord(file);
  return (
    <div className="flex max-w-full items-center gap-2.5">
      <span className="grid size-9 shrink-0 place-items-center rounded-full bg-info/15 text-info">
        <Icon className="size-4" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span dir="auto" className="block text-sm font-medium wrap-anywhere">
          {name}
        </span>
        <span className="block text-xs text-muted-foreground">{details(file, note)}</span>
      </span>
      {save && file.ready && (
        <Button variant="ghost" size="icon-sm" aria-label={'Download ' + name} onClick={() => save(file)}>
          <Download aria-hidden />
        </Button>
      )}
    </div>
  );
}

/** One picture over the whole page, and the ways to the ones before and after it. */
function PictureViewer({
  pictures,
  shown,
  onShow,
  onClosed,
}: {
  pictures: TaskMessageFile[];
  shown: string | null;
  onShow: (id: string | null) => void;
  onClosed: () => void;
}) {
  const {save} = useFiles();
  const at = pictures.findIndex(file => file.id === shown);
  const file = pictures[at];
  const step = (by: 1 | -1) => pictures[at + by] && onShow(pictures[at + by]!.id);
  return (
    <Dialog open={!!file} onOpenChange={open => !open && onShow(null)}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className={cn(
          'dark top-0 left-0 flex h-dvh max-w-none translate-none flex-col gap-0 rounded-none border-0 p-0',
          'text-foreground sm:max-w-none',
        )}
        onCloseAutoFocus={event => {
          event.preventDefault();
          onClosed();
        }}
        onKeyDown={event => {
          if (event.key === 'ArrowLeft') step(-1);
          if (event.key === 'ArrowRight') step(1);
        }}
      >
        <DialogTitle className="sr-only">Photo</DialogTitle>
        <div className="flex items-center gap-1 p-2">
          {pictures.length > 1 && (
            <>
              <Button
                variant="ghost"
                size="icon-lg"
                aria-label="Photo before"
                disabled={at < 1}
                onClick={() => step(-1)}
              >
                <ChevronLeft aria-hidden />
              </Button>
              <span className="text-sm tabular-nums">
                {at + 1} of {pictures.length}
              </span>
              <Button
                variant="ghost"
                size="icon-lg"
                aria-label="Next photo"
                disabled={at === pictures.length - 1}
                onClick={() => step(1)}
              >
                <ChevronRight aria-hidden />
              </Button>
            </>
          )}
          <span className="flex-1" />
          {save && file && (
            <Button variant="ghost" size="icon-lg" aria-label="Download the photo" onClick={() => save(file)}>
              <Download aria-hidden />
            </Button>
          )}
          <DialogClose asChild>
            <Button variant="ghost" size="icon-lg" aria-label="Close the photo">
              <X aria-hidden />
            </Button>
          </DialogClose>
        </div>
        {file && <LargePicture key={file.id} file={file} />}
      </DialogContent>
    </Dialog>
  );
}

/** A picture in the space there is. A tap shows it in its own size, to move about in, and another one takes it back. */
function LargePicture({file}: {file: TaskMessageFile}) {
  const {address, failed, again} = useAddress(file, true);
  const [full, setFull] = React.useState(false);
  return (
    <div className={cn('min-h-0 flex-1', full ? 'overflow-auto' : 'flex items-center justify-center')}>
      {address ? (
        <img
          src={address}
          alt="Photo"
          onClick={() => setFull(!full)}
          className={full ? 'max-w-none cursor-zoom-out' : 'max-h-full max-w-full cursor-zoom-in'}
        />
      ) : failed ? (
        <Button variant="outline" onClick={again}>
          Couldn’t load. Try again
        </Button>
      ) : (
        <Spinner />
      )}
    </div>
  );
}
