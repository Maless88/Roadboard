import { createElement, isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ArchitectureImpact, ArchitectureImpactNode } from '@/lib/api';
import { enDict } from '@/lib/i18n/en';
import { itDict } from '@/lib/i18n/it';
import { ImpactView } from './node-impact-panel';


const labels = enDict.codeflow.drawer;


function node(type: string, path: string | null = null): ArchitectureImpactNode {

  return { id: `id-${type}`, type, name: `name-${type}`, path };
}


const data: ArchitectureImpact = {
  triggerNode: node('trigger'),
  direct: [node('app', 'apps/web'), node('package')],
  indirect: [node('module')],
  remote: [node('service')],
};


const empty: ArchitectureImpact = { triggerNode: node('trigger'), direct: [], indirect: [], remote: [] };


function props(overrides: Partial<Parameters<typeof ImpactView>[0]> = {}) {

  return { loading: false, error: false, data, labels, onSelectNode: vi.fn(), ...overrides };
}


function render(overrides: Partial<Parameters<typeof ImpactView>[0]> = {}): string {

  return renderToStaticMarkup(createElement(ImpactView, props(overrides)));
}


type ButtonProps = { type?: string; onClick?: () => void; children?: ReactNode };


function buttons(tree: ReactNode): ButtonProps[] {

  if (Array.isArray(tree)) return tree.flatMap(buttons);

  if (!isValidElement<ButtonProps>(tree)) return [];

  return tree.type === 'button' ? [tree.props] : buttons(tree.props.children);
}


describe('ImpactView', () => {

  it('lists every node under its own hop group with count, type and path', () => {

    const sections = render().split('<section>').slice(1);

    expect(sections).toHaveLength(3);
    expect(sections[0]).toContain(`${labels.impactDirect} (2)`);
    expect(sections[0]).toContain('name-app');
    expect(sections[0]).toContain('>app<');
    expect(sections[0]).toContain('apps/web');
    expect(sections[0]).toContain('name-package');
    expect(sections[1]).toContain(`${labels.impactIndirect} (1)`);
    expect(sections[1]).toContain('name-module');
    expect(sections[2]).toContain(`${labels.impactRemote} (1)`);
    expect(sections[2]).toContain('name-service');
  });

  it('shows the loading state alone', () => {

    const html = render({ loading: true, data: null });

    expect(html).toContain(labels.loading);
    expect(html).not.toContain(labels.noImpact);
    expect(html).not.toContain('<section>');
  });

  it('shows three empty groups and one message when nothing depends on the node', () => {

    const html = render({ data: empty });

    expect(html.split(labels.noImpact)).toHaveLength(2);
    expect(html.split('(0)')).toHaveLength(4);
  });

  it('shows only an alert on error', () => {

    const html = render({ error: true, data: empty });

    expect(html).toContain('role="alert"');
    expect(html).toContain('text-red-400');
    expect(html).toContain(labels.impactError);
    expect(html).not.toContain(labels.noImpact);
    expect(html).not.toContain('<section>');
  });

  it('selects the clicked node', () => {

    const onSelectNode = vi.fn();
    const found = buttons(ImpactView(props({ onSelectNode })));

    expect(found.map((b) => b.type)).toEqual(['button', 'button', 'button', 'button']);
    found[2].onClick?.();

    expect(onSelectNode).toHaveBeenCalledExactlyOnceWith('id-module');
  });

  it.each([enDict, itDict])('states the hop range in the remote label', (dict) => {

    expect(dict.codeflow.drawer.impactRemote).toContain('3–10');
  });

  it('has the same drawer keys in en and it', () => {

    expect(Object.keys(enDict.codeflow.drawer).sort()).toEqual(Object.keys(itDict.codeflow.drawer).sort());
  });
});
