import { loadIndex } from '../lib/index-store.mjs';
import { createApiHandler } from '../lib/response.mjs';

export default createApiHandler(() => {
  const index = loadIndex();
  return {
    count: index.total_problems,
    data: {
      status: 'ok',
      dataset_loaded: true,
      dataset_version: index.dataset_version,
      total_problems: index.total_problems,
      integrity: index.integrity,
      catalog_quality: index.catalog_quality
    }
  };
}, 'public, max-age=60, s-maxage=300');
