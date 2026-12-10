import type { PortableDocument } from './types';


// Contract §Serialisation: objects are rebuilt with keys in contract order (an allow-list),
// then `JSON.stringify(doc, null, 2) + "\n"`.
export function serialiseDocument(doc: PortableDocument): string {
  const ordered = {
    format: doc.format,
    schemaVersion: doc.schemaVersion,
    exportedAt: doc.exportedAt,
    generator: doc.generator,
    includes: {
      decisions: doc.includes.decisions,
      memory: doc.includes.memory,
      completionNotes: doc.includes.completionNotes,
    },
    project: {
      name: doc.project.name,
      slug: doc.project.slug,
      description: doc.project.description,
      status: doc.project.status,
    },
    phases: doc.phases.map((x) => ({
      ref: x.ref,
      title: x.title,
      description: x.description,
      status: x.status,
      orderIndex: x.orderIndex,
      startDate: x.startDate,
      endDate: x.endDate,
      decisionRef: x.decisionRef,
    })),
    tasks: doc.tasks.map((x) => ({
      ref: x.ref,
      phaseRef: x.phaseRef,
      title: x.title,
      description: x.description,
      status: x.status,
      priority: x.priority,
      dueDate: x.dueDate,
      completedAt: x.completedAt,
      completionNotes: x.completionNotes,
    })),
    decisions: doc.decisions.map((x) => ({
      ref: x.ref,
      title: x.title,
      summary: x.summary,
      rationale: x.rationale,
      outcome: x.outcome,
      status: x.status,
      impactLevel: x.impactLevel,
      resolvedAt: x.resolvedAt,
    })),
    memory: doc.memory.map((x) => ({
      ref: x.ref,
      type: x.type,
      title: x.title,
      body: x.body,
    })),
  };

  return JSON.stringify(ordered, null, 2) + '\n';
}
