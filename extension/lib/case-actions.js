export function removeSelectedCases(cases, rubrics) {
  const removed = cases.flatMap((value, index) =>
    value.enabled
      ? [
          {
            value: structuredClone(value),
            index,
            rubric: rubrics[value.id]
              ? structuredClone(rubrics[value.id])
              : null,
          },
        ]
      : [],
  );
  const ids = new Set(removed.map((r) => r.value.id)),
    nextRubrics = { ...rubrics };
  for (const id of ids) delete nextRubrics[id];
  return {
    cases: cases.filter((c) => !ids.has(c.id)),
    rubrics: nextRubrics,
    removed,
  };
}
export function restoreCases(cases, rubrics, removed) {
  const next = [...cases],
    nextRubrics = { ...rubrics };
  let restored = 0;
  for (const item of [...removed].sort((a, b) => a.index - b.index)) {
    if (next.some((c) => c.id === item.value.id)) continue;
    next.splice(
      Math.min(item.index, next.length),
      0,
      structuredClone(item.value),
    );
    if (item.rubric) nextRubrics[item.value.id] = structuredClone(item.rubric);
    restored++;
  }
  return { cases: next, rubrics: nextRubrics, restored };
}
