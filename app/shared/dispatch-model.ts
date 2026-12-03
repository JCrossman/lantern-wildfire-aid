export type MapPoint = { x: number; y: number };
export const PROGRAM_HEADER = "x-dispatch-program";
export const mapSize = { width: 620, height: 440 };
const points = (pairs: number[][]): MapPoint[] => pairs.map(([x, y]) => ({ x, y }));
export const zones = [
  { id: "pine", name: "Pine Crossing", count: 6, boundary: points([[56, 48], [294, 40], [315, 164], [267, 262], [66, 242]]), label: [165, 28],
    locations: points([[112, 92], [209, 82], [258, 145], [180, 170], [99, 206], [230, 228]]) },
  { id: "river", name: "Riverbank", count: 5, boundary: points([[325, 44], [567, 70], [550, 246], [361, 266], [321, 172]]), label: [446, 42],
    locations: points([[385, 90], [495, 117], [421, 164], [515, 206], [382, 230]]) },
  { id: "ridge", name: "West Ridge", count: 4, boundary: points([[67, 264], [270, 285], [355, 289], [547, 270], [510, 393], [99, 401]]), label: [292, 415],
    locations: points([[144, 325], [255, 354], [366, 328], [459, 359]]) },
] as const;
export type ZoneId = typeof zones[number]["id"];
// Each service is one funded Lantern Pay allowance category, spent at that category's fictional partner.
// Health support is a pharmacy allowance; clinical needs never leave this App.
export const services = [
  { id: "lodging", label: "Lodging", basis: "$180 / household / night", provider: "Pine Lodge", category: "lodging" },
  { id: "groceries", label: "Food & essentials", basis: "$35 / person / day", provider: "Northfield Market", category: "groceries" },
  { id: "transport", label: "Transport", basis: "$80 / household; $160 with mobility support", provider: "Ridewell Community Transport", category: "transport" },
  { id: "health", label: "Health support reserve", basis: "$120 / household selected for health support, spent at a pharmacy", provider: "Riverbend Pharmacy", category: "pharmacy" },
  { id: "pets", label: "Pet support", basis: "$25 / pet / day", provider: "Pine Pet Centre", category: "pets" },
] as const;
export type Service = typeof services[number]["id"];
export type FundedCategory = typeof services[number]["category"];
export const serviceForCategory = (category: string) => services.find(s => s.category === category);
export const needLabels = {
  oxygen: "Oxygen tank / equipment",
  power: "Powered medical device",
  cold: "Medication refrigeration",
  mobility: "Mobility assistance",
  evacuation: "Evacuation assistance",
} as const;
export type Need = keyof typeof needLabels;
export type Household = {
  id: string; firstName: string; zone: ZoneId; people: number; pets: number;
  needs: Need[]; language: string; handoff: string; pickup: string; location: MapPoint;
};
const profiles: Omit<Household, "id" | "zone" | "pickup" | "location">[] = [
  { firstName: "Maya", people: 2, pets: 1, needs: ["oxygen", "power", "evacuation"], language: "English", handoff: "Reported oxygen cylinder and a powered concentrator. Backup supply and power availability unverified. Confirm equipment and assisted transport with the clinical team." },
  { firstName: "Samir", people: 4, pets: 0, needs: ["cold"], language: "English / Arabic", handoff: "Reported refrigeration-dependent medication. Cold storage access unverified; pharmacist to confirm transport and storage requirements. No medication names or doses collected." },
  { firstName: "Elise", people: 1, pets: 0, needs: ["mobility", "evacuation"], language: "French", handoff: "Reported wheelchair use and need for an accessible vehicle. Step-free pickup requested; transfer assistance must be confirmed by trained staff." },
  { firstName: "Noah", people: 3, pets: 2, needs: [], language: "English", handoff: "No additional support needs in this synthetic profile. This is not a clinical assessment." },
  { firstName: "Anika", people: 2, pets: 0, needs: ["power"], language: "English / Punjabi", handoff: "Reported powered medical device. Device type, backup battery duration and charging needs unverified. Request a clinical equipment check; no automated medical priority assigned." },
  { firstName: "Daniel", people: 5, pets: 1, needs: ["evacuation"], language: "English", handoff: "No vehicle available in this scenario. Household requests coordinated pickup together; route and vehicle capacity not verified." },
  { firstName: "Lin", people: 2, pets: 0, needs: ["cold", "mobility"], language: "English", handoff: "Reported walker use and refrigerated medication. Step-free transport and medication storage need confirmation with the household and pharmacist." },
  { firstName: "Alex", people: 3, pets: 0, needs: [], language: "English", handoff: "No additional support needs in this synthetic profile. This is not a clinical assessment." },
];
export function generateHouseholds(selected: ZoneId[]): Household[] {
  return zones.filter(zone => selected.includes(zone.id)).flatMap(zone =>
    Array.from({ length: zone.count }, (_, i) => {
      // Use the zone's stable index, not its position in the user's selection.
      const index = zones.findIndex(candidate => candidate.id === zone.id);
      const profile = profiles[(index * 3 + i) % profiles.length];
      return { ...profile, needs: [...profile.needs], id: `${zone.id.toUpperCase()}-${String(i + 1).padStart(2, "0")}`, zone: zone.id, location: { ...zone.locations[i] }, pickup: `Fictional ${zone.name} assembly point ${i % 2 + 1}` };
    }));
}
export const allHouseholds = generateHouseholds(zones.map(zone => zone.id));
const cross = (a: MapPoint, b: MapPoint, c: MapPoint) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
const onSegment = (p: MapPoint, a: MapPoint, b: MapPoint) =>
  Math.abs(cross(a, b, p)) < 1e-8 && p.x >= Math.min(a.x, b.x) && p.x <= Math.max(a.x, b.x) &&
  p.y >= Math.min(a.y, b.y) && p.y <= Math.max(a.y, b.y);
function intersects(a: MapPoint, b: MapPoint, c: MapPoint, d: MapPoint) {
  return (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) ||
    onSegment(a, c, d) || onSegment(b, c, d) || onSegment(c, a, b) || onSegment(d, a, b);
}
export function boundaryError(boundary: MapPoint[]): string {
  if (boundary.length < 3) return "Add at least three corners to enclose an area.";
  if (boundary.length > 32) return "Use at most 32 corners. Undo a corner or draw a simpler boundary.";
  if (boundary.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < 0 || p.y < 0 || p.x > mapSize.width || p.y > mapSize.height)) return "Keep every corner inside the fictional map.";
  if (new Set(boundary.map(p => `${p.x},${p.y}`)).size !== boundary.length) return "Corners cannot overlap. Move a corner or undo the last one.";
  for (let i = 0; i < boundary.length; i++) {
    const a = boundary[i], b = boundary[(i + 1) % boundary.length], c = boundary[(i + 2) % boundary.length];
    if (Math.abs(cross(a, b, c)) < 1e-8 && (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y) < 0) return "The boundary folds back on itself. Move or remove a corner.";
    for (let j = i + 2; j < boundary.length; j++) {
      if (i === 0 && j === boundary.length - 1) continue;
      if (intersects(a, b, boundary[j], boundary[(j + 1) % boundary.length])) return "Boundary edges cross. Move a corner or undo the last one.";
    }
  }
  const area = Math.abs(boundary.reduce((sum, p, i) => {
    const next = boundary[(i + 1) % boundary.length];
    return sum + p.x * next.y - next.x * p.y;
  }, 0)) / 2;
  return area < 1 ? "The boundary must enclose an area, not a line." : "";
}
function containsPoint(boundary: MapPoint[], p: MapPoint): boolean {
  let inside = false;
  for (let i = 0, j = boundary.length - 1; i < boundary.length; j = i++) {
    const a = boundary[j], b = boundary[i];
    // Households on the border are included, consistently for presets and drawn areas.
    if (onSegment(p, a, b)) return true;
    if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
export function householdsWithin(boundaries: MapPoint[][]): Household[] {
  for (const boundary of boundaries) {
    const error = boundaryError(boundary);
    if (error) throw new Error(error);
  }
  return allHouseholds.filter(h => boundaries.some(boundary => containsPoint(boundary, h.location)));
}
export function recommended(household: Household): Service[] {
  return services.filter(service => service.id !== "health" || household.needs.some(need => ["oxygen", "power", "cold"].includes(need)))
    .filter(service => service.id !== "pets" || household.pets > 0).map(service => service.id);
}
export function allocation(household: Household, days: number, selected: Service[]): Record<Service, number> {
  if (!Number.isInteger(days) || days < 1 || days > 7) throw new Error("Choose a planning period from 1 to 7 days.");
  const rates: Record<Service, number> = {
    lodging: 18000 * days, groceries: 3500 * household.people * days,
    transport: household.needs.includes("mobility") ? 16000 : 8000, health: 12000, pets: 2500 * household.pets * days,
  };
  return Object.fromEntries(services.map(service => [service.id, selected.includes(service.id) ? rates[service.id] : 0])) as Record<Service, number>;
}
export const total = (amounts: Record<Service, number>) => Object.values(amounts).reduce((sum, amount) => sum + amount, 0);
export const money = (cents: number) => new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(cents / 100);
