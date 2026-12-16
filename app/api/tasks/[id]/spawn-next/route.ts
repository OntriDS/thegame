// app/api/tasks/[id]/spawn-next/route.ts
// Manual trigger endpoint for JIT Model - spawns single recurrent instance on demand

import { NextRequest, NextResponse } from 'next/server';
import { getTaskById, upsertTask } from '@/data-store/datastore';
import { spawnNextRecurrentInstance, updateTemplateLastSpawnedDate, canSpawnMoreInstances } from '@/lib/utils/recurrent-task-utils';
import { EntityType, TaskType } from '@/types/enums';
import { toRecurrentUTC, fromRecurrentUTC } from '@/lib/utils/utc-utils';;
import { requireAdminOrM2MAuth } from '@/lib/api-auth';

function parseUtcScheduleDate(value: unknown, label: string, dateOnly: boolean): Date | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new Error(`${label} must be an ISO UTC date or timestamp.`);
  const trimmed = value.trim();
  const dateOnlyMatch = dateOnly && /^\d{4}-\d{2}-\d{2}$/.test(trimmed);
  const timestampMatch = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(trimmed);
  if (!dateOnlyMatch && !timestampMatch) {
    throw new Error(`${label} must be ${dateOnly ? 'YYYY-MM-DD or ' : ''}an ISO UTC timestamp ending in Z.`);
  }
  const parsed = new Date(dateOnlyMatch ? `${trimmed}T00:00:00.000Z` : trimmed);
  const canonicalTimestamp = timestampMatch
    ? (trimmed.includes('.') ? trimmed : trimmed.replace(/Z$/, '.000Z'))
    : '';
  if (!Number.isFinite(parsed.getTime()) || (timestampMatch && parsed.toISOString() !== canonicalTimestamp)) {
    throw new Error(`${label} is not a valid date.`);
  }
  if (dateOnlyMatch && parsed.toISOString().slice(0, 10) !== trimmed) {
    throw new Error(`${label} is not a valid calendar date.`);
  }
  if (dateOnly) parsed.setUTCHours(0, 0, 0, 0);
  return parsed;
}

/**
 * POST /api/tasks/[id]/spawn-next
 * Triggers manual generation of next recurrent instance from a template
 *
 * Request Body: Optional { dueDate?: UTC calendar date, scheduledStart?: UTC timestamp }.
 * A dueDate timestamp is normalized to its UTC calendar day at midnight.
 *
 * Response: {
 *   success: true | false
 *   instance?: Task - The spawned instance (if successful)
 *   error?: string - Error message if unsuccessful
 * }
 *
 * Authentication: Currently open (add authentication checks as needed)
 * Rate Limiting: Add rate limiting to prevent abuse (optional enhancement)
 */
export async function POST(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  if (!(await requireAdminOrM2MAuth(req))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const templateId = params.id;
  const { searchParams } = new URL(req.url);
  const isPreview = searchParams.get('preview') === '1';

  try {
    const rawBody = await req.text();
    let body: Record<string, unknown> = {};
    if (rawBody.trim()) {
      let parsedBody: unknown;
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        return NextResponse.json({ error: 'Request body must be valid JSON.' }, { status: 400 });
      }
      if (!parsedBody || typeof parsedBody !== 'object' || Array.isArray(parsedBody)) {
        return NextResponse.json({ error: 'Request body must be an object.' }, { status: 400 });
      }
      body = parsedBody as Record<string, unknown>;
    }
    const allowedKeys = new Set(['dueDate', 'scheduledStart']);
    const unknownKeys = Object.keys(body).filter(key => !allowedKeys.has(key));
    if (unknownKeys.length > 0) {
      return NextResponse.json({ error: `Unsupported spawn override: ${unknownKeys[0]}` }, { status: 400 });
    }
    let dueDateOverride: Date | undefined;
    let scheduledStartOverride: Date | undefined;
    try {
      dueDateOverride = parseUtcScheduleDate(body.dueDate, 'dueDate', true);
      scheduledStartOverride = parseUtcScheduleDate(body.scheduledStart, 'scheduledStart', false);
    } catch (error) {
      return NextResponse.json({ error: error instanceof Error ? error.message : 'Invalid spawn date override.' }, { status: 400 });
    }

    // 1. Validate template exists and is correct type
    const template = await getTaskById(templateId);
    if (!template) {
      return NextResponse.json(
        { error: 'Template not found' },
        { status: 404 }
      );
    }

    if (template.type !== TaskType.RECURRENT_TEMPLATE) {
      return NextResponse.json(
        { error: 'Not a RECURRENT_TEMPLATE' },
        { status: 400 }
      );
    }

    // 2. Validate template using unified validation
    const { validateSpawnOperation } = await import('@/lib/utils/recurrent-task-utils');
    const validation = await validateSpawnOperation(template);
    
    if (!validation.isValid) {
      return NextResponse.json(
        { 
          error: validation.errorMessage || 'Validation failed',
          errorCode: validation.errorCode
        },
        { status: 400 }
      );
    }

    // 3. Spawn next instance
    const result = await spawnNextRecurrentInstance(template, dueDateOverride, scheduledStartOverride);
    const instance = result.instance;

    if (!instance) {
      return NextResponse.json(
        {
          error: result.errorMessage || 'Could not find a valid next occurrence.',
          errorCode: result.errorCode,
        },
        { status: 400 }
      );
    }

    const nextDueDate = 'schedule' in instance ? instance.schedule?.dueDate : undefined;
    if (!nextDueDate) {
      return NextResponse.json(
        { error: 'Spawned instance has no canonical schedule due date.' },
        { status: 500 }
      );
    }

    // If this is just a preview, return the calculated date without side effects
    if (isPreview) {
      return NextResponse.json({
        success: true,
        nextDate: new Date(nextDueDate).toISOString()
      });
    }

    // 5. Persist instance (the API will convert to UTC midnight)
    // Note: The onTaskUpsert workflow will handle logging of CREATED event to avoid duplicates
    const savedInstance = await upsertTask(instance);

    // Keep the spawn cursor on the effective instance date, without moving it
    // backward when recording an explicitly historical occurrence.
    const currentCursor = template.context?.recurrence?.lastSpawnedDate;
    const currentCursorDate = currentCursor
      ? (currentCursor instanceof Date ? new Date(currentCursor.getTime()) : new Date(String(currentCursor)))
      : null;
    const effectiveDueDate = new Date(nextDueDate);
    const cursorDate = currentCursorDate && currentCursorDate.getTime() > effectiveDueDate.getTime()
      ? currentCursorDate
      : effectiveDueDate;
    await updateTemplateLastSpawnedDate(templateId, cursorDate);

    return NextResponse.json({
      success: true,
      instance: savedInstance
    });

  } catch (error: any) {
    console.error('[Spawn Next Instance] Error:', error);

    return NextResponse.json(
      { error: 'Failed to spawn instance' },
      { status: 500 }
    );
  }
}
