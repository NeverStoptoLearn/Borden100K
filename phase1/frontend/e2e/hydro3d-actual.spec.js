import { test } from '@playwright/test';
import { exerciseHydro3D } from './hydro3d-acceptance.mjs';

test.skip(process.env.BORDEN_HYDRO3D_E2E !== '1', 'Opt in to two bounded real no-pump solves');

test('real Borden worker, discrete native frames and scientific selection', async ({
  page,
}, info) => {
  test.setTimeout(240000);
  const appOrigin = process.env.BORDEN_E2E_APP_ORIGIN;
  const apiOrigin = process.env.BORDEN_E2E_API_ORIGIN ?? appOrigin;
  const sciencePython = process.env.BORDEN_SCIENCE_PYTHON;
  if (!appOrigin || !apiOrigin || !sciencePython) {
    throw Error('Set BORDEN_E2E_APP_ORIGIN and BORDEN_SCIENCE_PYTHON before the opt-in run');
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await exerciseHydro3D(page, {
    appOrigin,
    apiOrigin,
    sciencePython,
    outputDir: info.outputPath('scientific-evidence'),
  });
});
