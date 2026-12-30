const apiSourceRoot = new URL('../api/', import.meta.url).href;
const appSourceRoot = new URL('../src/', import.meta.url).href;

export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (error) {
    if (
      error?.code !== 'ERR_MODULE_NOT_FOUND' ||
      !context.parentURL
    ) {
      throw error;
    }

    if (context.parentURL.startsWith(apiSourceRoot) && specifier.endsWith('.js')) {
      return nextResolve(`${specifier.slice(0, -3)}.ts`, context);
    }

    if (context.parentURL.startsWith(appSourceRoot) && !/\.[a-z0-9]+$/i.test(specifier)) {
      for (const extension of ['.ts', '.tsx', '.js', '.jsx']) {
        try {
          return await nextResolve(`${specifier}${extension}`, context);
        } catch {
          // Try the next source extension; preserve the original resolution error below.
        }
      }
    }

    throw error;
  }
}
