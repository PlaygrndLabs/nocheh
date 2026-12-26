/** What each UTC day cost, or its model calls. On its own so the chart library stays out of the first page load. */
import {useState} from 'react';
import {Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis} from 'recharts';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {cost, count} from '../../lib/system-format';
import {Details} from '../../ui/details';
import {Segmented} from '../../ui/form';
import {Section, SectionHeader} from '../../ui/section';
import {addRow, emptyTotal, type UsageRow} from '../../lib/system-usage';

const label = (day: string) =>
  new Date(day + 'T00:00:00Z').toLocaleDateString(undefined, {month: 'short', day: 'numeric', timeZone: 'UTC'});

const dollars = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 0,
  // Enough for a quarter of any top line, such as $0.225.
  maximumSignificantDigits: 4,
});

export default function DailyChart({rows, since, today}: {rows: UsageRow[]; since: string; today: string}) {
  const days: string[] = [];
  for (
    let day = new Date(since + 'T00:00:00Z');
    day.toISOString().slice(0, 10) <= today;
    day.setUTCDate(day.getUTCDate() + 1)
  )
    days.push(day.toISOString().slice(0, 10));
  const data = days.map(day => {
    const total = rows.filter(row => row.day === day).reduce(addRow, emptyTotal());
    return {day, label: label(day), calls: total.calls, cost: total.cost, total};
  });
  // Where no price is known there is no cost to draw, so the calls show until the owner picks.
  const [picked, setPicked] = useState<'cost' | 'calls' | null>(null);
  const measure = picked ?? (data.some(point => point.cost > 0) ? 'cost' : 'calls');
  return (
    <Section>
      <SectionHeader
        title="Per day"
        description="Days are counted in UTC."
        action={
          <Segmented
            size="sm"
            label="Show per day"
            value={measure}
            onChange={setPicked}
            options={[
              {value: 'cost', label: 'Cost'},
              {value: 'calls', label: 'Calls'},
            ]}
          />
        }
      />
      <div
        className="h-40 px-2 sm:px-4"
        role="img"
        aria-label={measure === 'cost' ? 'Cost per day' : 'Model calls per day'}
      >
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{top: 8, right: 8, bottom: 0, left: 0}}>
            <CartesianGrid stroke="var(--border)" vertical={false} />
            <XAxis
              dataKey="label"
              tick={{fill: 'var(--muted-foreground)', fontSize: 11}}
              tickLine={false}
              axisLine={false}
              minTickGap={16}
            />
            <YAxis
              allowDecimals={measure === 'cost'}
              tickCount={4}
              tickFormatter={(value: number) => (measure === 'cost' ? dollars.format(value) : count(value))}
              tick={{fill: 'var(--muted-foreground)', fontSize: 11}}
              tickLine={false}
              axisLine={false}
              width={44}
            />
            <Tooltip
              cursor={{fill: 'var(--muted)'}}
              content={({active, payload}) => {
                const point = active && payload?.[0]?.payload;
                if (!point) return null;
                return (
                  <div className="rounded-lg border bg-card px-3 py-2 text-xs shadow-lg">
                    <p className="font-medium">{point.label}</p>
                    <p className="tabular mt-0.5 text-muted-foreground">
                      {count(point.calls)} calls · {point.calls ? cost(point.total) : '$0.00'}
                    </p>
                  </div>
                );
              }}
            />
            <Bar
              dataKey={measure}
              fill="var(--chart-1)"
              radius={[4, 4, 0, 0]}
              maxBarSize={28}
              isAnimationActive={false}
            />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <Details summary="Show as a table" className="px-4 pt-1 pb-3">
        <Table aria-label="Cost and model calls per day">
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Day (UTC)</TableHead>
              <TableHead scope="col" className="text-right">
                Calls
              </TableHead>
              <TableHead scope="col" className="text-right">
                Cost
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.map(point => (
              <TableRow key={point.day}>
                <TableCell>{point.label}</TableCell>
                <TableCell className="tabular text-right">{count(point.calls)}</TableCell>
                <TableCell className="tabular text-right">{point.calls ? cost(point.total) : '—'}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Details>
    </Section>
  );
}
