export class GeometryError extends Error {
  status: number;
  code: string;
  details: unknown;

  constructor(status: number, code: string, message: string, details: unknown = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function postGeometry<T>(path: string, body: unknown): Promise<T> {
  const geometryUrl = process.env.GEOMETRY_URL || 'http://127.0.0.1:8000';
  const res = await fetch(`${geometryUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    let payload: Record<string, unknown> = {};
    try {
      payload = (await res.json()) as Record<string, unknown>;
    } catch {
      // ignore
    }
    const detail = (payload.detail ?? payload) as Record<string, unknown>;
    throw new GeometryError(
      res.status,
      String(detail.code || 'geometry_error'),
      String(detail.message || `Geometry service error (${res.status})`),
      detail.details ?? null
    );
  }

  return (await res.json()) as T;
}

export function solveLayouts(input: unknown) {
  return postGeometry<{
    plot_area_sqm: number;
    buildable_area_sqm: number;
    warnings: string[];
    candidates: Array<{
      layout_id: string;
      name: string;
      strategy: string;
      scores: Record<string, number>;
      building_model: Record<string, unknown>;
    }>;
  }>('/internal/layouts/solve', input);
}

export function scoreLayout(input: unknown) {
  return postGeometry<{
    vastu_mode: string;
    overall_score: number;
    rooms: Array<Record<string, unknown>>;
  }>('/internal/layouts/score', input);
}

export function draftStructure(input: unknown) {
  return postGeometry<Record<string, unknown>>('/internal/structure/draft', input);
}

export function validateModel(input: unknown) {
  return postGeometry<{
    valid: boolean;
    warnings: string[];
    updated_model: Record<string, unknown>;
  }>('/internal/model/validate', input);
}

export function computeTakeoff(input: unknown) {
  return postGeometry<{
    total_built_up_sqm: number;
    total_built_up_sqft: number;
    quantities: Record<string, number>;
  }>('/internal/takeoff', input);
}
