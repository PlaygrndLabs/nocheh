/**
 * Messages › Import: bring old Telegram chats in from a Telegram Desktop
 * export. Upload, check what's inside, choose where each chat belongs, then
 * import with progress. Importing never sends old replies.
 */
import {useRef, useState} from 'react';
import {FileArchive, FolderOpen, History, Upload} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {NativeSelect, NativeSelectOption} from '@/components/ui/native-select';
import {apiBase, apiPost, authedFetch} from '../../lib/api';
import {useServedGroups} from '../../lib/chat-directory';
import {currentAppId, isOn} from '../../lib/chats-model';
import {useParam} from '../../lib/navigation';
import {useResource, refreshResources} from '../../lib/resource';
import {href, setParams} from '../../lib/routes';
import {useSettings} from '../../lib/settings';
import {cn} from '../../lib/utils';
import {
  canStart,
  dateSpan,
  fullTime,
  imagesCostLabel,
  summariesCostLabel,
  importStatus,
  isResume,
  learningCostLabel,
  matchingGroup,
  planUpload,
  preparationLabel,
  problemText,
  secretCheckCostLabel,
  sizeLabel,
  voiceCostLabel,
  type ImportJob,
} from '../../lib/messages-format';
import {Action, LinkButton} from '../../ui/action';
import {Section, SectionBody, SectionHeader} from '../../ui/section';
import {Stat, Meter} from '../../ui/stat';
import {EmptyState, LoadError, LoadingRows, Notice} from '../../ui/states';
import {StatusBadge} from '../../ui/status';
import {useFeedback} from '../../ui/overlay';
import {importScope, useChatNames} from './chat-names';
import {List} from '../../ui/list';
import {TickLine} from '../../ui/form';

/** Browsers read this non-standard attribute to let the owner pick a whole folder. */
const folderPicker = {webkitdirectory: ''} as Record<string, string>;

const UPLOAD_PIECE = 16 * 1024 * 1024;

export function ImportView() {
  const jobs = useResource<ImportJob[]>('/jobs', 4000);
  const selectedId = useParam('job');
  const imports = (jobs.data ?? []).filter(job => job.kind === 'import');
  const selected = imports.find(job => job.id === selectedId) ?? null;
  const [upload, setUpload] = useState<{done: number; total: number; stage: string; error: string} | null>(null);
  const feedback = useFeedback();

  async function send(chosen: File[]) {
    if (!chosen.length) return;
    const plan = planUpload(chosen.map(file => ({name: file.webkitRelativePath || file.name, size: file.size})));
    const files = plan.upload.map(index => chosen[index]!);
    if (plan.problem) {
      setUpload({done: 0, total: files.length, stage: '', error: plan.problem});
      return;
    }
    setUpload({done: 0, total: files.length, stage: 'Starting upload…', error: ''});
    try {
      // The server checks its free disk space for the whole import before any file is sent.
      const job = await apiPost<ImportJob>('/jobs', {bytes: plan.bytes});
      let done = 0;
      for (const file of files) {
        const name = file.webkitRelativePath || file.name;
        // Large files go in pieces, so a proxy's request size limit doesn't stop them.
        for (let offset = 0; offset === 0 || offset < file.size; offset += UPLOAD_PIECE) {
          const end = Math.min(file.size, offset + UPLOAD_PIECE),
            more = end < file.size;
          const response = await authedFetch(
            `${apiBase}/jobs/${job.id}/upload?name=${encodeURIComponent(name)}&offset=${offset}${more ? '&more=1' : ''}`,
            {
              method: 'PUT',
              body: file.slice(offset, end),
            },
          );
          if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'request_failed');
          if (more)
            setUpload({
              done,
              total: files.length,
              stage: `Uploading file ${done + 1} of ${files.length} (${Math.round((end / file.size) * 100)}%)`,
              error: '',
            });
        }
        done++;
        setUpload({done, total: files.length, stage: `Uploaded ${done} of ${files.length} files`, error: ''});
      }
      setUpload({done, total: files.length, stage: 'Checking the export…', error: ''});
      await apiPost(`/jobs/${job.id}/preview`, plan.leftOut.length ? {left_out: plan.leftOut} : {});
      await refreshResources();
      setUpload(null);
      setParams({job: job.id}, true);
      feedback.toast('Export checked. Review it below, then start the import.');
    } catch (error) {
      setUpload(current => ({done: current?.done ?? 0, total: files.length, stage: '', error: problemText(error)}));
      void refreshResources();
    }
  }

  return (
    <div className="space-y-5">
      <Section>
        <SectionHeader
          title="Import Telegram history"
          description="In Telegram Desktop, open a chat or Settings › Advanced › Export Telegram data, and choose JSON."
        />
        <SectionBody className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <FilePick
              label="Choose ZIP or JSON"
              icon={FileArchive}
              accept=".json,.zip"
              disabled={!!upload && !upload.error}
              onFiles={send}
              primary
            />
            <FilePick
              label="Choose export folder"
              icon={FolderOpen}
              folder
              disabled={!!upload && !upload.error}
              onFiles={send}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            Pick the folder or a ZIP to include photos, voice notes and videos; a JSON file alone brings text only.
            Limits: 128 MB for the messages file (result.json) and 4 GB in all. A file over 50 MB is left out; its
            message is still imported.
          </p>
          {upload && !upload.error && <Meter caption value={upload.done} max={upload.total} label={upload.stage} />}
          {upload?.error && (
            <Notice
              tone="bad"
              title="The export wasn’t imported"
              action={
                <Button size="sm" variant="ghost" onClick={() => setUpload(null)}>
                  Dismiss
                </Button>
              }
            >
              {upload.error}
            </Notice>
          )}
        </SectionBody>
      </Section>

      {selected && <ImportReview key={selected.id} job={selected} />}
      {selectedId && !selected && jobs.data && (
        <Notice tone="warn" title="That import isn’t in the list any more">
          Choose one from the history below.
        </Notice>
      )}

      <Section>
        <SectionHeader title="Past imports" />
        {jobs.error && <LoadError what="imports" onRetry={() => void refreshResources()} className="mx-4 mt-3" />}
        {!jobs.data && !jobs.error && <LoadingRows rows={2} />}
        {jobs.data && !imports.length && (
          <EmptyState icon={History} title="No imports yet">
            Imports you start appear here with their progress, so you can come back and resume one.
          </EmptyState>
        )}
        {!!imports.length && (
          <ul className="border-t">
            {imports.map(job => {
              const status = importStatus(job);
              const total = job.preview?.messages ?? 0;
              return (
                <li key={job.id} className="border-b last:border-b-0">
                  <button
                    type="button"
                    onClick={() => setParams({job: job.id === selectedId ? null : job.id})}
                    aria-current={job.id === selectedId || undefined}
                    className={cn(
                      'flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-left text-sm hover:bg-accent/60',
                      job.id === selectedId && 'bg-accent/50',
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">
                        {job.preview?.chats.map(chat => chat.name).join(', ') || 'Telegram export'}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {fullTime(job.created_at)}
                        {total ? ` · ${job.completed} of ${total} messages` : ''}
                      </span>
                    </span>
                    <StatusBadge tone={status.tone} dot>
                      {status.label}
                    </StatusBadge>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Section>
    </div>
  );
}

function FilePick({
  label,
  icon: Icon,
  accept,
  folder,
  disabled,
  primary,
  onFiles,
}: {
  label: string;
  icon: typeof Upload;
  accept?: string;
  folder?: boolean;
  disabled?: boolean;
  primary?: boolean;
  onFiles: (files: File[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button variant={primary ? 'default' : 'outline'} disabled={disabled} onClick={() => input.current?.click()}>
        <Icon aria-hidden /> {label}
      </Button>
      <input
        ref={input}
        type="file"
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        accept={accept}
        multiple={folder}
        {...(folder ? folderPicker : {})}
        onChange={event => {
          const files = [...(event.target.files ?? [])];
          event.target.value = '';
          onFiles(files);
        }}
      />
    </>
  );
}

function ImportReview({job}: {job: ImportJob}) {
  const settings = useSettings();
  const served = useServedGroups(60000);
  const chatName = useChatNames();
  const feedback = useFeedback();
  const resume = isResume(job);
  const [mapping, setMapping] = useState<Record<string, string>>(job.mapping ?? {});
  const [learn, setLearn] = useState(job.review_approved ?? false);
  const [busy, setBusy] = useState<'start' | 'cancel' | null>(null);
  const [problem, setProblem] = useState('');
  const preview = job.preview;
  const status = importStatus(job);
  const editable = job.state === 'ready' && !resume;
  const owner = settings.saved('TELEGRAM_OWNER_ID');
  // History can be shared with a group Nocheh is on in, any of them, named by its current Telegram id as the import
  // maps chats.
  const targets = new Map<string, string | null>();
  for (const chat of served.items) {
    const id = currentAppId(chat);
    if (id && chat.kind === 'group' && isOn(chat)) targets.set(id, chat.name?.trim() || null);
  }
  const groups = [...targets.keys()];
  const groupName = (id: string) => targets.get(id) ?? chatName(id);
  const chosenMapping = resume ? (job.mapping ?? {}) : mapping;
  /** What its messages are kept under: the chat it was given to, or the import's own. */
  const keptIn = (chat: {id: string; type?: string}) => chosenMapping[chat.id] || importScope(chat);
  const chosenLearn = resume ? (job.review_approved ?? false) : learn;
  // A chat mapped anywhere but the owner's private chat goes to a group, as the server checks it: the owner confirms
  // sharing whether or not this page has loaded that group.
  const shared = Object.values(chosenMapping).some(target => !owner || target !== owner);

  async function act(action: 'start' | 'cancel') {
    if (action === 'start' && shared && editable) {
      const ok = await feedback.confirm({
        title: 'Share imported history with a group?',
        body: 'Everyone the assistant answers in that group may get answers based on the chats you mapped to it.',
        confirm: 'Start import',
      });
      if (!ok) return;
    }
    if (action === 'cancel') {
      const ok = await feedback.confirm({
        title: 'Stop this import?',
        body: 'Messages already imported stay. You can resume later with the same choices.',
        confirm: 'Stop import',
      });
      if (!ok) return;
    }
    setBusy(action);
    setProblem('');
    try {
      await apiPost(
        `/jobs/${job.id}/${action}`,
        action === 'start' ? {mapping: chosenMapping, review_approved: chosenLearn} : {},
      );
      feedback.toast(
        action === 'cancel'
          ? 'Import stopped. Messages already imported are kept.'
          : 'Import started. Old messages never get replies.',
      );
    } catch (error) {
      setProblem(problemText(error));
    } finally {
      setBusy(null);
      void refreshResources();
    }
  }

  if (!preview)
    return (
      <Section>
        <SectionHeader
          title={job.state === 'preview_failed' ? 'Couldn’t read this export' : 'Upload not finished'}
          description={
            job.state === 'preview_failed'
              ? `${problemText(job.error)} Choose the export again above.`
              : 'This export was never checked, so it can’t be imported. Choose the export again above.'
          }
          action={
            <StatusBadge tone={status.tone} dot>
              {status.label}
            </StatusBadge>
          }
        />
        <SectionBody />
      </Section>
    );

  const total = preview.messages;
  return (
    <Section>
      <SectionHeader
        title="Review and import"
        description={`Uploaded ${fullTime(job.created_at)}`}
        action={
          <>
            <StatusBadge tone={status.tone} dot>
              {status.label}
            </StatusBadge>
            <Button variant="ghost" size="sm" onClick={() => setParams({job: null})}>
              Close
            </Button>
          </>
        }
      />
      <SectionBody className="space-y-5">
        <div className="grid grid-cols-3 gap-2 sm:gap-3">
          <Stat label="Messages" value={total.toLocaleString()} />
          <Stat label="Files included" value={preview.supplied_files.toLocaleString()} />
          <Stat
            label="Files missing"
            value={preview.missing_files.toLocaleString()}
            tone={preview.missing_files ? 'warn' : undefined}
          />
        </div>
        {dateSpan(preview.first_at, preview.last_at) && (
          <p className="text-sm text-muted-foreground">Messages from {dateSpan(preview.first_at, preview.last_at)}</p>
        )}
        {preview.missing_files > 0 && (
          <p className="text-xs text-muted-foreground">
            Messages with missing files are still imported with their text.
          </p>
        )}
        {!!preview.off_record_messages && (
          <p className="text-xs text-muted-foreground">
            {preview.off_record_messages.toLocaleString()}{' '}
            {preview.off_record_messages === 1 ? 'message is' : 'messages are'} off the record and left out.
          </p>
        )}
        {!!preview.too_large_files && (
          <Notice
            tone="warn"
            title={`${preview.too_large_files.toLocaleString()} ${preview.too_large_files === 1 ? 'file is' : 'files are'} over 50 MB and left out`}
          >
            Their messages are imported with their text, but the files aren’t kept
            {preview.too_large?.length
              ? `: ${preview.too_large.map(file => `${file.name} (${sizeLabel(file.size)})`).join(', ')}${preview.too_large_files > preview.too_large.length ? ', …' : ''}.`
              : '.'}
          </Notice>
        )}

        <div className="space-y-2">
          <h3 className="text-sm font-semibold">Where each chat belongs</h3>
          <p className="text-sm text-muted-foreground">
            {resume
              ? 'Chosen when the import started. They can’t change, even when it resumes.'
              : 'By default an imported chat is private to you. Mapping it to a group lets the assistant use it there.'}
          </p>
          {editable && !served.complete && !served.loading && (
            <Notice tone="warn" title="Some groups may be missing">
              Couldn’t load every group Nocheh is on in, so the choices below may not list them all. This page tries
              again in a minute.
            </Notice>
          )}
          <List bordered>
            {preview.chats.map(chat => (
              <li
                key={chat.id}
                className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between"
              >
                <label htmlFor={`map-${chat.id}`} className="min-w-0 text-sm">
                  <span className="block truncate font-medium" dir="auto">
                    {job.state === 'complete' ? (
                      <a href={href('messages', {chat: keptIn(chat)})} className="underline-offset-4 hover:underline">
                        {chat.name}
                      </a>
                    ) : (
                      chat.name
                    )}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {chat.messages.toLocaleString()} messages
                    {chat.topics ? ` · ${chat.topics.toLocaleString()} ${chat.topics === 1 ? 'topic' : 'topics'}` : ''}
                    {dateSpan(chat.first_at, chat.last_at) ? ` · ${dateSpan(chat.first_at, chat.last_at)}` : ''}
                  </span>
                  {(() => {
                    const match = matchingGroup(chat, groups);
                    return editable && match && chosenMapping[chat.id] !== match ? (
                      <span className="block text-xs text-warning">
                        This is {groupName(match)}. Share it with that chat so messages already saved aren’t kept twice.
                      </span>
                    ) : null;
                  })()}
                </label>
                <NativeSelect
                  id={`map-${chat.id}`}
                  className="sm:w-72"
                  value={chosenMapping[chat.id] ?? ''}
                  disabled={!editable || !!busy}
                  onChange={event => {
                    const next = {...mapping};
                    if (event.target.value) next[chat.id] = event.target.value;
                    else delete next[chat.id];
                    setMapping(next);
                  }}
                >
                  <NativeSelectOption value="">Private to you (separate history)</NativeSelectOption>
                  {owner && (
                    <NativeSelectOption value={owner}>Add to your private chat with the assistant</NativeSelectOption>
                  )}
                  {groups.map(group => (
                    <NativeSelectOption key={group} value={group}>
                      Share with {groupName(group)}
                    </NativeSelectOption>
                  ))}
                  {chosenMapping[chat.id] &&
                    chosenMapping[chat.id] !== owner &&
                    !groups.includes(chosenMapping[chat.id]!) && (
                      <NativeSelectOption value={chosenMapping[chat.id]}>
                        {chatName(chosenMapping[chat.id]!)}
                      </NativeSelectOption>
                    )}
                </NativeSelect>
              </li>
            ))}
          </List>
        </div>

        <TickLine
          className="rounded-lg border p-3"
          checked={chosenLearn}
          disabled={!editable || !!busy}
          onChange={setLearn}
        >
          <span className="font-medium">Let the assistant learn from this history</span>
          <span className="mt-0.5 block text-sm text-muted-foreground">
            Optional. Without it, imported messages are kept and searchable but not learned from. With it, long-term
            memory learns from them; Assistant notes learn from live chats only.
            {resume ? ' This choice is kept when resuming.' : ''}
            {job.preview && ' ' + learningCostLabel(job.preview.learning)}
          </span>
        </TickLine>

        {job.state !== 'ready' && total > 0 && (
          <Meter
            caption
            value={job.completed}
            max={total}
            label={`${job.completed.toLocaleString()} of ${total.toLocaleString()} messages${job.duplicates ? ` · ${job.duplicates.toLocaleString()} already kept` : ''}`}
          />
        )}
        {job.state === 'complete' && job.prepared && !job.prepared_at && (
          <Meter
            caption
            value={job.prepared.ready + job.prepared.failed}
            max={Math.max(1, job.prepared.total)}
            label={preparationLabel(job.prepared)}
          />
        )}
        {job.state === 'complete' && job.prepared_at && (
          <p className="text-sm text-muted-foreground">
            Ready: every message is saved, read and checked for secrets. You can ask about this chat now.
          </p>
        )}
        {job.error && (
          <Notice tone={job.state === 'failed' ? 'bad' : 'warn'} title="Last problem">
            {problemText(job.error)}
          </Notice>
        )}
        {problem && (
          <Notice tone="bad" title="Didn’t work">
            {problem}
          </Notice>
        )}

        <div className="flex flex-wrap items-center gap-2 border-t pt-4">
          {canStart(job) && (
            <Action busy={busy === 'start'} disabled={!!busy} onClick={() => void act('start')}>
              {job.completed || resume ? 'Resume import' : 'Start import'}
            </Action>
          )}
          {job.state === 'running' && (
            <Action variant="destructive" busy={busy === 'cancel'} disabled={!!busy} onClick={() => void act('cancel')}>
              Stop import
            </Action>
          )}
          {job.state === 'complete' && (
            // One chat opens by itself; of several, each name above opens its own.
            <LinkButton
              variant="outline"
              href={href('messages', {chat: preview.chats.length === 1 ? keptIn(preview.chats[0]!) : undefined})}
            >
              See imported messages
            </LinkButton>
          )}
          <span className="text-xs text-muted-foreground">
            Old messages are archived only; no replies are sent.
            {job.preview && ' ' + secretCheckCostLabel(job.preview.secret_check)}
            {job.preview?.voice?.notes || job.preview?.voice?.videos ? ' ' + voiceCostLabel(job.preview.voice) : ''}
            {job.preview?.images?.count ? ' ' + imagesCostLabel(job.preview.images) : ''}
            {job.preview?.summaries?.files ? ' ' + summariesCostLabel(job.preview.summaries) : ''}
            {job.preview && ' These costs are for the whole export; a message Nocheh already has costs nothing.'}
          </span>
        </div>
      </SectionBody>
    </Section>
  );
}
