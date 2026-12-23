import assert from "node:assert/strict";
import test from "node:test";

import { renderToStaticMarkup } from "react-dom/server";

import { ScoreGauge, metricValueStyle } from "./stock-rating-tab";

const fills = (html: string) => (html.match(/data-testid="rating-gauge-fill"/g) ?? []).length;

test("gauge: missing score shows muted dash and no fill", () => {
  const html = renderToStaticMarkup(<ScoreGauge score={null} color={null} label="Finsepa Rating not available" />);
  assert.equal(fills(html), 0);
  assert.match(html, />—</);
  assert.match(html, /var\(--fs-fg-muted\)/);
  assert.match(html, /aria-label="Finsepa Rating not available"/);
});

test("gauge: fill is proportional, including partial segments", () => {
  assert.equal(fills(renderToStaticMarkup(<ScoreGauge score={0} color="#E5484D" label="0" />)), 0);
  assert.equal(fills(renderToStaticMarkup(<ScoreGauge score={10} color="#E5484D" label="10" />)), 1);
  assert.equal(fills(renderToStaticMarkup(<ScoreGauge score={73} color="#30A46C" label="73" />)), 4);
  const full = renderToStaticMarkup(<ScoreGauge score={100} color="#2CD86F" label="100" />);
  assert.equal(fills(full), 5);
  assert.match(full, />100</);
});

test("metricValueStyle: zone colors, distinct blue for unranked, none for missing", () => {
  assert.equal(metricValueStyle(null), undefined);
  assert.match(String(metricValueStyle("unranked")?.color), /#3E7BFA/);
  assert.match(String(metricValueStyle("poor")?.color), /#E5484D/);
  assert.match(String(metricValueStyle("excellent")?.color), /#2CD86F/);
  const zoneColors = ["poor", "weak", "fair", "strong", "excellent"].map((z) => metricValueStyle(z as "poor")?.color);
  assert.ok(!zoneColors.includes(metricValueStyle("unranked")?.color));
});
