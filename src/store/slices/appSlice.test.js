import fs from 'fs';
import path from 'path';
import { createAppSlice } from './appSlice';

const collectNonTestSourceFiles = (dirPath, files = []) => {
  if (!fs.existsSync(dirPath)) return files;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      collectNonTestSourceFiles(fullPath, files);
    } else if (
      /\.(js|jsx|ts|tsx)$/.test(entry.name) &&
      !/\.test\.(js|jsx|ts|tsx)$/.test(entry.name)
    ) {
      files.push(fullPath);
    }
  }
  return files;
};

describe('appSlice Noky single source of truth (S02-06)', () => {
  test('createAppSlice omits isConnectedToNokySt and setIsConnectedToNokySt while keeping wifiNameSt and setWifiNameSt (AC-1)', () => {
    const set = jest.fn();
    const slice = createAppSlice(set);

    expect('isConnectedToNokySt' in slice).toBe(false);
    expect('setIsConnectedToNokySt' in slice).toBe(false);
    expect(slice.wifiNameSt).toBe('');
    expect(typeof slice.setWifiNameSt).toBe('function');

    slice.setWifiNameSt('Noky');
    expect(set).toHaveBeenCalledWith({ wifiNameSt: 'Noky' });
  });

  test('non-test source files under web/src and web/api contain zero isConnectedToNoky or isConnectedToNokySt references (AC-5)', () => {
    const webRoot = path.resolve(__dirname, '..', '..', '..');
    const sourceFiles = [
      ...collectNonTestSourceFiles(path.join(webRoot, 'src')),
      ...collectNonTestSourceFiles(path.join(webRoot, 'api')),
    ];

    const matches = [];
    for (const filePath of sourceFiles) {
      const content = fs.readFileSync(filePath, 'utf8');
      if (/\bisConnectedToNoky(?:St)?\b/.test(content)) {
        matches.push(path.relative(webRoot, filePath));
      }
    }

    expect(matches).toEqual([]);
  });
});
