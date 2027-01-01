import { NextResponse } from 'next/server';
import type { InventoryItem } from '@rasayani/shared/types';
import { createServerSupabaseClient, getOrgId } from '@/lib/supabase';

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = (await request.json()) as {
      addQty?: number;
      current_stock?: number;
      actorName?: string;
      reason?: string;
    };

    const supabase = createServerSupabaseClient();
    const orgId = getOrgId();

    const { data: existing, error: fetchError } = await supabase
      .from('inventory_items')
      .select('*')
      .eq('id', id)
      .eq('org_id', orgId)
      .maybeSingle();

    if (fetchError) {
      return NextResponse.json({ error: fetchError.message }, { status: 500 });
    }
    if (!existing) {
      return NextResponse.json(
        { error: `Inventory item ${id} not found.` },
        { status: 404 }
      );
    }

    const prevStock = Number(existing.current_stock);
    let nextStock = prevStock;

    if (typeof body.addQty === 'number' && Number.isFinite(body.addQty)) {
      if (body.addQty <= 0) {
        return NextResponse.json(
          { error: 'addQty must be positive.' },
          { status: 400 }
        );
      }
      nextStock = Math.round((prevStock + body.addQty) * 100) / 100;
    } else if (
      typeof body.current_stock === 'number' &&
      Number.isFinite(body.current_stock)
    ) {
      if (body.current_stock < 0) {
        return NextResponse.json(
          { error: 'current_stock cannot be negative.' },
          { status: 400 }
        );
      }
      nextStock = Math.round(body.current_stock * 100) / 100;
    } else {
      return NextResponse.json(
        { error: 'Provide addQty (> 0) or current_stock (>= 0).' },
        { status: 400 }
      );
    }

    const { data: updated, error: updateError } = await supabase
      .from('inventory_items')
      .update({ current_stock: nextStock })
      .eq('id', id)
      .eq('org_id', orgId)
      .select('*')
      .single();

    if (updateError || !updated) {
      return NextResponse.json(
        { error: updateError?.message ?? 'Failed to restock item.' },
        { status: 500 }
      );
    }

    const actorName =
      body.actorName?.trim() ||
      request.headers.get('x-operator-name') ||
      'Clinic Operator (Web)';

    await supabase.from('audit_logs').insert({
      org_id: orgId,
      record_id: null,
      action: 'stock_restock',
      actor_type: 'web_user',
      actor_identifier: actorName,
      actor_role: 'web_dashboard',
      previous_state: existing,
      new_state: updated,
      reason:
        body.reason?.trim() ||
        `Restocked ${existing.sku} (${prevStock} -> ${nextStock} ${existing.unit})`,
    });

    const normalized: InventoryItem = {
      ...(updated as InventoryItem),
      current_stock: Number(updated.current_stock),
      low_stock_threshold: Number(updated.low_stock_threshold),
    };

    return NextResponse.json({ item: normalized }, { status: 200 });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unexpected server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
