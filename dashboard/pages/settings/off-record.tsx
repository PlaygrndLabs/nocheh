import {useRef, useState} from 'react';
import {X} from 'lucide-react';
import {addOffRecordTags, offRecordTags} from '../../lib/off-record';
import {useSettings} from '../../lib/settings';
import {Button, Card, CardHeader, Input, Notice, SettingRow} from '../../ui/core';
import {Unsaved} from './telegram';

const setting = 'NOCHEH_OFF_RECORD_TAGS';

/** The hashtags that keep a message off the record (ADR-0455): the owner adds and removes them. */
export function OffRecordSettings() {
  const s = useSettings();
  const [typed, setTyped] = useState('');
  const [problem, setProblem] = useState('');
  const tags = offRecordTags(s.value(setting));
  const box = useRef<HTMLInputElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const save = (next: string[]) => {
    setProblem('');
    s.set(setting, next.join(','));
  };
  const add = () => {
    if (!typed.trim()) return;
    const added = addOffRecordTags(tags, typed);
    if ('problem' in added) return setProblem(added.problem);
    setTyped('');
    save(added.tags);
    box.current?.focus();
  };
  const remove = (tag: string) => {
    save(tags.filter(other => other !== tag));
    // Its button is gone, so the keyboard goes on from here and not from the top of the page.
    card.current?.focus();
  };
  return (
    <Card>
      <CardHeader
        title="Off the record"
        description="Nocheh never saves, reads or answers a Telegram message with one of these hashtags."
        className="pb-3"
      />
      <div className="border-t border-line">
        <SettingRow
          title={
            <>
              Hashtags
              <Unsaved show={s.changed(setting)} />
            </>
          }
          description={
            problem ? (
              <span className="text-bad" role="alert">
                {problem}
              </span>
            ) : typed.trim() ? (
              // Text left in the box would otherwise look saved when the owner presses Save.
              'Press Add to put it in the list.'
            ) : (
              'To remove an older message for good, edit it to add one, or reply to it with only the hashtag.'
            )
          }
          htmlFor="off-record-tag"
        >
          <div className="space-y-2 outline-none" ref={card} tabIndex={-1}>
            {tags.length > 0 && (
              <ul className="flex flex-wrap gap-1.5" aria-label="Off-the-record hashtags">
                {tags.map(tag => (
                  <li
                    key={tag}
                    className="inline-flex max-w-full items-center gap-1 rounded-full border border-line bg-subtle py-0.5 pr-1 pl-2.5 text-xs"
                  >
                    <span className="truncate" dir="auto">
                      {'#' + tag}
                    </span>
                    <button
                      type="button"
                      disabled={s.busy}
                      aria-label={'Remove #' + tag}
                      className="rounded-full p-0.5 text-muted hover:bg-line hover:text-fg"
                      onClick={() => remove(tag)}
                    >
                      <X className="size-3.5" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <form
              className="flex gap-2"
              onSubmit={e => {
                e.preventDefault();
                add();
              }}
            >
              <Input
                ref={box}
                id="off-record-tag"
                autoComplete="off"
                dir="auto"
                placeholder="#secret"
                value={typed}
                disabled={s.busy}
                onChange={e => {
                  setTyped(e.target.value);
                  setProblem('');
                }}
              />
              <Button type="submit" disabled={s.busy}>
                Add
              </Button>
            </form>
          </div>
        </SettingRow>
        {!tags.length && (
          <div className="border-t border-line px-5 py-4">
            <Notice tone="warn" title="No hashtag is off the record.">
              Nocheh saves every message it gets.
            </Notice>
          </div>
        )}
      </div>
    </Card>
  );
}
