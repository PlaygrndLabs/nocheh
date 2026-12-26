/**
 * A forum group's topics. Telegram doesn't let bots list topics, so new ones
 * appear when used, and older quiet ones can be added by link. A topic is named
 * by its group's Nocheh id and its number in Telegram, or by its link; the
 * server finds the chats either names (ADR-0252).
 */
import {useState} from 'react';
import {Hash, Plus} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {chatName, type Chat} from '../../lib/chats-model';
import {Action} from '../../ui/action';
import {FormField} from '../../ui/form';
import {Section, SectionBody, SectionHeader} from '../../ui/section';
import {StatusBadge} from '../../ui/status';
import {Dialog} from '../../ui/overlay';
import {ActionError, chatHref, useAction} from './shared';
import {List} from '../../ui/list';

/** A busy group's topics start with this many, so the card stays short. */
const FEW = 6;

export function TopicsCard({group, topics}: {group: Chat; topics: Chat[]}) {
  const action = useAction();
  const [adding, setAdding] = useState(false);
  const [all, setAll] = useState(false);
  const shown = all || topics.length <= FEW + 1 ? topics : topics.slice(0, FEW);
  return (
    <Section>
      <SectionHeader
        title="Topics"
        description="New topics show up once someone writes in them."
        action={
          <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
            <Plus aria-hidden /> Add an older topic
          </Button>
        }
      />
      <SectionBody className="pt-3">
        {topics.length ? (
          <List bordered>
            {shown.map(topic => (
              <li key={topic.space_id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
                <Hash className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <a
                  href={chatHref(topic.space_id)}
                  className="min-w-0 flex-1 truncate text-sm font-medium hover:underline"
                  dir="auto"
                >
                  {chatName(topic)}
                </a>
                {topic.closed && <Badge variant="secondary">Closed</Badge>}
                {topic.registered && <StatusBadge tone="info">Added by you</StatusBadge>}
                {!topic.observed_at && !topic.registered && <Badge variant="secondary">No messages yet</Badge>}
                {topic.registered && (
                  <Action
                    size="sm"
                    variant="ghost"
                    busy={action.busy === topic.space_id}
                    disabled={!!action.busy}
                    aria-label={'Remove ' + chatName(topic) + ' from the list'}
                    onClick={() =>
                      void action.run(
                        topic.space_id,
                        '/telegram/topics',
                        {action: 'remove', chat_id: group.space_id, topic_id: Number(topic.topic_key)},
                        {success: 'Topic removed from the list.', operation: false},
                      )
                    }
                  >
                    Remove
                  </Action>
                )}
              </li>
            ))}
            {shown.length < topics.length && (
              <li>
                <Button variant="ghost" size="sm" className="w-full" onClick={() => setAll(true)}>
                  Show all {topics.length} topics
                </Button>
              </li>
            )}
          </List>
        ) : (
          <p className="text-sm text-muted-foreground">No topics seen yet.</p>
        )}
        <ActionError text={action.error} />
      </SectionBody>
      <AddTopic group={group} open={adding} onOpenChange={setAdding} />
    </Section>
  );
}

function AddTopic({group, open, onOpenChange}: {group: Chat; open: boolean; onOpenChange: (open: boolean) => void}) {
  const [link, setLink] = useState('');
  const [name, setName] = useState('');
  const action = useAction();
  const submit = async () => {
    const ref = link.trim();
    // A number is the topic's own number in this group; anything else is a topic link.
    const target = /^\d+$/.test(ref) ? {chat_id: group.space_id, topic_id: Number(ref)} : {link: ref};
    const result = await action.run(
      'add',
      '/telegram/topics',
      {action: 'add', name: name.trim(), ...target},
      {
        success: 'Topic added.',
        operation: false,
      },
    );
    if (result) {
      setLink('');
      setName('');
      onOpenChange(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        if (!next) action.clear();
        onOpenChange(next);
      }}
      title="Add an older topic"
      description="In Telegram, open the topic and use Copy link. Adding a topic changes nobody’s access."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Action busy={action.busy === 'add'} disabled={!link.trim() || !name.trim()} onClick={() => void submit()}>
            Add topic
          </Action>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={event => {
          event.preventDefault();
          if (link.trim() && name.trim()) void submit();
        }}
      >
        <FormField label="Topic link or number" htmlFor="topic-link">
          <Input
            id="topic-link"
            value={link}
            placeholder="https://t.me/c/…/12"
            onChange={event => setLink(event.target.value)}
          />
        </FormField>
        <FormField label="Topic name" htmlFor="topic-name">
          <Input
            id="topic-name"
            value={name}
            dir="auto"
            maxLength={128}
            onChange={event => setName(event.target.value)}
          />
        </FormField>
        <button type="submit" hidden />
      </form>
      <ActionError text={action.error} />
    </Dialog>
  );
}
