export const SCENARIO_SPEEDS = [1, 10, 60, 3600] as const;

export type ScenarioSpeed = (typeof SCENARIO_SPEEDS)[number];

export function isScenarioSpeed(value: unknown): value is ScenarioSpeed {
  return (
    typeof value === "number" &&
    SCENARIO_SPEEDS.includes(value as ScenarioSpeed)
  );
}
