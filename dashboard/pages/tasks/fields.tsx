/** Form fields the Tasks page, its add form and the task panel share. */
import {NativeSelect, NativeSelectOption} from '@/components/ui/native-select';
import {useResource} from '../../lib/resource';
import {FormField} from '../../ui/form';
import {archivedScopes, liveScopes, scopeName, type Person, type Scope} from './model';
import {Chip, ChipList} from '../../ui/chip';

/** The list a task belongs to: personal, or a project's own. An archived project takes no task, so only the one the task is in shows. */
export function ListField({
  id,
  scopes,
  scope,
  onScope,
  disabled,
  hint,
}: {
  id: string;
  scopes: Scope[];
  scope: string;
  onScope: (value: string) => void;
  disabled?: boolean;
  hint?: string;
}) {
  const offered = [...liveScopes(scopes), ...archivedScopes(scopes).filter(row => row.id === scope)];
  if (!offered.some(row => row.id !== 'personal')) return null;
  return (
    <FormField label="List" htmlFor={id + '-list'} className="w-44" {...(hint ? {hint} : {})}>
      <NativeSelect id={id + '-list'} value={scope} disabled={disabled} onChange={event => onScope(event.target.value)}>
        {offered.map(row => (
          <NativeSelectOption key={row.id} value={row.id}>
            {scopeName(row)}
            {row.state === 'archived' && ' (archived)'}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </FormField>
  );
}

export const sameTag = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase();
/** Text typed into the tag box that isn't added yet still counts. */
export const withPending = (tags: string[], pending: string) => {
  const text = pending.trim().replace(/\s+/g, ' ').slice(0, 40);
  return text && !tags.some(tag => sameTag(tag, text)) ? [...tags, text] : tags;
};

/** Tags like a multi-select column: type one and press Enter, or pick one already in use. */
export function TagsField({
  id,
  tags,
  onTags,
  pending,
  onPending,
  known,
  className,
}: {
  id: string;
  tags: string[];
  onTags: (tags: string[]) => void;
  pending: string;
  onPending: (text: string) => void;
  known: string[];
  className?: string;
}) {
  const add = () => {
    onTags(withPending(tags, pending).slice(0, 20));
    onPending('');
  };
  return (
    <>
      <FormField label="Tags" htmlFor={id + '-tags'} {...(className ? {className} : {})}>
        <div className="flex min-h-9 flex-wrap items-center gap-1 rounded-lg border bg-card px-1.5 py-0.5 focus-within:border-primary">
          {tags.map(tag => (
            <Chip key={tag} remove={'Remove tag ' + tag} onRemove={() => onTags(tags.filter(item => item !== tag))}>
              {tag}
            </Chip>
          ))}
          <input
            id={id + '-tags'}
            value={pending}
            maxLength={40}
            list={id + '-known-tags'}
            placeholder={tags.length ? '' : 'Optional'}
            className="h-7 min-w-20 flex-1 bg-transparent px-1 text-sm outline-none placeholder:text-muted-foreground"
            onChange={event => onPending(event.target.value.replace(',', ''))}
            onKeyDown={event => {
              if (event.key === 'Enter' || event.key === ',') {
                if (!pending.trim()) return;
                event.preventDefault();
                add();
              } else if (event.key === 'Backspace' && !pending && tags.length) onTags(tags.slice(0, -1));
            }}
          />
        </div>
      </FormField>
      <datalist id={id + '-known-tags'}>
        {known
          .filter(name => !tags.some(tag => sameTag(tag, name)))
          .map(name => (
            <NativeSelectOption key={name} value={name} />
          ))}
      </datalist>
    </>
  );
}

/** People Nocheh knows, from Memory › People. */
export function PeopleField({
  id,
  label,
  hint,
  people,
  onPeople,
}: {
  id: string;
  label: string;
  hint: string;
  people: Person[];
  onPeople: (people: Person[]) => void;
}) {
  const known = useResource<{entities: Person[]}>('/entities?kind=person&q=&after=&state=active', 60000);
  const others = (known.data?.entities ?? []).filter(person => !people.some(chosen => chosen.id === person.id));
  return (
    <FormField label={label} htmlFor={id} hint={hint}>
      <div className="space-y-2">
        {!!people.length && (
          <ChipList label={'Chosen ' + label.toLowerCase()}>
            {people.map(person => (
              <Chip
                key={person.id}
                item
                remove={'Remove ' + person.name}
                onRemove={() => onPeople(people.filter(item => item.id !== person.id))}
              >
                {person.name}
              </Chip>
            ))}
          </ChipList>
        )}
        <NativeSelect
          id={id}
          value=""
          disabled={!others.length}
          onChange={event => {
            const person = others.find(row => row.id === event.target.value);
            if (person) onPeople([...people, {id: person.id, name: person.name}]);
          }}
        >
          <NativeSelectOption value="">
            {known.data && !others.length ? 'No more people to add' : 'Add a person…'}
          </NativeSelectOption>
          {others.map(person => (
            <NativeSelectOption key={person.id} value={person.id}>
              {person.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
    </FormField>
  );
}
