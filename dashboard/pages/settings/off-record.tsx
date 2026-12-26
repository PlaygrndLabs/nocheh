import {useRef, useState} from 'react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {addOffRecordTags, offRecordTags} from '../../lib/off-record';
import {href} from '../../lib/routes';
import {useSettings} from '../../lib/settings';
import {Section, SectionHeader} from '../../ui/section';
import {SettingRow} from '../../ui/setting';
import {Notice} from '../../ui/states';
import {Unsaved} from './telegram';
import {Chip, ChipList} from '../../ui/chip';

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
    <Section>
      <SectionHeader
        title="Off the record"
        description={
          <>
            Nocheh never saves, reads or answers a Telegram message with one of these hashtags. A #credential message
            saves its secret instead, which shows under{' '}
            <a className="link" href={href('keys', {view: 'secrets'})}>
              Keys › Saved secrets
            </a>
            .
          </>
        }
      />
      <div className="border-t">
        <SettingRow
          title={
            <>
              Hashtags
              <Unsaved show={s.changed(setting)} />
            </>
          }
          description={
            problem ? (
              <span className="text-destructive" role="alert">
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
              <ChipList label="Off-the-record hashtags">
                {tags.map(tag => (
                  <Chip key={tag} item disabled={s.busy} remove={'Remove #' + tag} onRemove={() => remove(tag)}>
                    {'#' + tag}
                  </Chip>
                ))}
              </ChipList>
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
              <Button variant="outline" type="submit" disabled={s.busy}>
                Add
              </Button>
            </form>
          </div>
        </SettingRow>
        {!tags.length && (
          <div className="border-t px-4 py-4">
            <Notice tone="warn" title="No hashtag is off the record.">
              Nocheh saves every message it gets.
            </Notice>
          </div>
        )}
      </div>
    </Section>
  );
}
