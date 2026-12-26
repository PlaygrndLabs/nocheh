/** Narrows a list to one person: the people open under the search box while it is in use, like the chats beside it. */
import {useState} from 'react';
import {Check} from 'lucide-react';
import {Input} from '@/components/ui/input';
import {personOptions, type Person} from '../../lib/memory-sources';
import {useResource} from '../../lib/resource';
import {cn} from '../../lib/utils';
import {Chip, ChipList} from '../../ui/chip';
import {useDebounced} from './shared';

/** The person's name, also when the first page of people doesn't hold them, as after a link from People. */
export function usePersonName(id: string): string | null {
  const person = useResource<{entity: Person}>(id ? '/entities/' + id : null, 60000);
  return person.data?.entity.name ?? (person.error ? 'Unknown person' : null);
}

export function PersonPicker({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (id: string) => void;
}) {
  const [typed, setTyped] = useState('');
  const [open, setOpen] = useState(false);
  const query = useDebounced(typed.trim());
  const found = useResource<{entities: Person[]}>(
    '/entities?' + new URLSearchParams({kind: 'person', q: query, after: '', state: 'active'}),
    60000,
  );
  const name = usePersonName(value);
  const people = personOptions(found.data?.entities ?? [], value && name ? {id: value, name} : null);
  const pick = (person: string) => {
    setOpen(false);
    setTyped('');
    onChange(person === value ? '' : person);
  };
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {value && (
        <ChipList label={'Chosen: ' + label}>
          <Chip item remove={'Remove ' + (name ?? 'person')} onRemove={() => onChange('')}>
            {name ?? 'Loading…'}
          </Chip>
        </ChipList>
      )}
      <div
        className="relative"
        onBlur={event => !event.currentTarget.contains(event.relatedTarget) && setOpen(false)}
        onKeyDown={event => {
          if (event.key !== 'Escape') return;
          // The browser would clear the search box by itself, and that change would open the list again.
          event.preventDefault();
          setTyped('');
          setOpen(false);
        }}
      >
        <Input
          id={id}
          type="search"
          value={typed}
          placeholder="Search by name"
          onFocus={() => setOpen(true)}
          onChange={event => {
            setTyped(event.target.value);
            setOpen(true);
          }}
        />
        {open && (
          <div className="absolute inset-x-0 top-full z-20 mt-1 max-h-48 overflow-y-auto rounded-lg border bg-card shadow-lg">
            {!found.data ? (
              <p className="px-3 py-2 text-sm text-muted-foreground">
                {found.error ? 'People couldn’t be loaded. Try again shortly.' : 'Loading…'}
              </p>
            ) : (
              <ul role="listbox" aria-label={label}>
                {people.map(person => (
                  <li key={person.id} role="option" aria-selected={person.id === value}>
                    <button
                      type="button"
                      onClick={() => pick(person.id)}
                      className={cn(
                        'flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-accent/50',
                        person.id === value && 'bg-accent',
                      )}
                    >
                      <span className="min-w-0 flex-1 truncate" dir="auto">
                        {person.name}
                      </span>
                      <Check
                        className={cn('size-4 shrink-0 text-primary', person.id !== value && 'invisible')}
                        aria-hidden
                      />
                    </button>
                  </li>
                ))}
                {!people.length && <li className="px-3 py-2 text-sm text-muted-foreground">No one by that name.</li>}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
