export function assetRegistry(identity) {
  const assets = new Map();
  return {
    assets,
    register(type, sourceIds, kind, reference, details) {
      if (
        !Array.isArray(sourceIds) ||
        !sourceIds.length ||
        !sourceIds.every((id) => typeof id === 'string' && id.length > 0) ||
        !['published', 'derived', 'schematic'].includes(kind)
      )
        throw Error('工程资产来源无效');
      const assetId = type + ':' + sourceIds.join('+') + ':' + assets.size;
      const record = Object.freeze({
        asset_id: assetId,
        asset_type: type,
        source_kind: kind,
        source_id: sourceIds.join(' / '),
        source_ids: Object.freeze([...sourceIds]),
        source_reference: reference,
        scenario_id: identity.scenario_id,
        scenario_version: identity.scenario_version,
        coordinate_frame: identity.coordinate_frame ?? 'synthetic_local_m',
        display_only: true,
        ...details,
      });
      assets.set(assetId, record);
      return record;
    },
  };
}

export function roadStatus(edgeIds, request, seconds, observedUntil) {
  if (
    !request ||
    !Number.isFinite(seconds) ||
    seconds < 0 ||
    !Number.isFinite(observedUntil) ||
    seconds > observedUntil
  )
    return '当前帧无道路通行记录';
  if (!Array.isArray(request.closures)) return '当前运行未提供封路配置';
  const closed = new Set(
    request.closures
      .filter((row) => seconds >= row.start_s && seconds < row.stop_s)
      .map((row) => row.edge_id),
  );
  const affected = edgeIds.filter((id) => closed.has(id));
  return affected.length ? '已配置封路 ' + affected.join('、') : '当前时刻无配置封路';
}
