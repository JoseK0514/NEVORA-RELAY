import { useState } from 'react';
import { ActionButton } from '../../ui/parts.tsx';
import { ConfirmSheet, Empty, FormSheet, Row, Screen, Section, useActions, useLoad, useOwner } from '../kit.tsx';
import { useBackToSetup } from '../setup.ts';
import type { Part } from '../skeleton.tsx';
import { TextField } from './parts.tsx';
import type { MenuCatalog, Station } from './types.ts';
import { missingPresets } from './words.ts';

const STATIONS_SHAPE: Part[] = [{ title: true, rows: 3, end: true, foot: true }];

type Open = { kind: 'add' } | { kind: 'rename' | 'remove'; station: Station };

/** Where food is prepared. Each station gets its own ticket screen. */
export function StationsScreen() {
  const owner = useOwner();
  const load = useLoad<MenuCatalog>('/menu');
  const runner = useActions();
  const [open, setOpen] = useState<Open | null>(null);
  const manage = owner.can('config.manage');
  const back = useBackToSetup();
  const close = () => setOpen(null);
  const add = (label: string) => owner.command('config.createStation', { label });
  return (
    <Screen
      title="Stations"
      back={back}
      load={load}
      waiting={STATIONS_SHAPE}
      runner={runner}
      testId="stations"
      actions={manage ? <ActionButton title="Add station" icon="plus" small onClick={() => setOpen({ kind: 'add' })} testId="add-station" /> : undefined}
    >
      {({ stations }) => {
        const presets = missingPresets(stations);
        return (
          <>
            {stations.length === 0 ? (
              <Section>
                <Empty title="No stations yet" icon="grid">
                  Stations are where food is prepared. Each gets its own ticket screen.
                </Empty>
              </Section>
            ) : (
              <Section title="Your stations" footer="A station with open tickets or routed items can’t be removed.">
                {stations.map((station) => (
                  <Row
                    key={station.id}
                    title={station.label}
                    testId={`station-${station.label}`}
                    trailing={
                      manage ? (
                        <span className="s-row-actions">
                          <ActionButton title="Rename" label={`Rename ${station.label}`} kind="plain" small onClick={() => setOpen({ kind: 'rename', station })} testId={`station-rename-${station.label}`} />
                          <ActionButton title="Remove" label={`Remove ${station.label}`} kind="plain" small onClick={() => setOpen({ kind: 'remove', station })} testId={`station-remove-${station.label}`} />
                        </span>
                      ) : undefined
                    }
                  />
                ))}
              </Section>
            )}
            {manage && presets.length > 0 ? (
              <Section title="Ready-made" footer="Tap to add one. Rename it afterwards, or use “Add station” for one with your own name.">
                <div className="s-presets">
                  {presets.map((name) => (
                    <ActionButton key={name} title={name} label={`Add ${name}`} icon="plus" kind="plain" pending={runner.isPending(`add-${name}`)} disabled={runner.pending.size > 0} onClick={() => void runner.run(`add-${name}`, () => add(name), `${name} added`)} testId={`preset-${name}`} />
                  ))}
                </div>
              </Section>
            ) : null}
            {open?.kind === 'add' ? (
              <NameSheet title="New station" label="Name, e.g. Grill" confirm="Add" start="" hint="The name staff see on tickets and on the station’s screen." send={add} done={(label) => runner.confirm(`${label} added`)} onClose={close} />
            ) : null}
            {open?.kind === 'rename' ? (
              <NameSheet title="Rename station" label="Name" confirm="Save" start={open.station.label} send={(label) => owner.command('config.updateStation', { stationId: open.station.id, label })} done={(label) => runner.confirm(`Renamed to ${label}`)} onClose={close} />
            ) : null}
            {open?.kind === 'remove' ? (
              <ConfirmSheet
                title="Remove this station?"
                message="Its screen stops receiving tickets. A station with open tickets or routed items can’t be removed."
                confirm={`Remove ${open.station.label}`}
                cancel="Keep it"
                act={() => owner.command('config.updateStation', { stationId: open.station.id, active: false })}
                done={() => runner.confirm(`${open.station.label} removed`)}
                onClose={close}
              />
            ) : null}
          </>
        );
      }}
    </Screen>
  );
}

function NameSheet({ title, label, confirm, start, hint, send, done, onClose }: { title: string; label: string; confirm: string; start: string; hint?: string; send: (name: string) => Promise<unknown>; done: (name: string) => void; onClose: () => void }) {
  const runner = useActions();
  const [name, setName] = useState(start);
  const wanted = name.trim();
  const submit = async () => {
    const ok = await runner.run('name', () => send(wanted));
    if (ok) done(wanted);
    return ok;
  };
  return (
    <FormSheet title={title} confirm={confirm} disabled={!wanted} runner={runner} submit={submit} onClose={onClose} testId="station-sheet">
      <TextField label={label} value={name} onChange={setName} hint={hint} maxLength={60} testId="station-name" />
    </FormSheet>
  );
}
