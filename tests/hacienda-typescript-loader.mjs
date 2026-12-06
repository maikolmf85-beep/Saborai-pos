const sourceRoot = new URL('../src/', import.meta.url).href;

export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (error) {
    const isProjectSource = context.parentURL?.startsWith(sourceRoot);
    const isRelativeWithoutExtension = specifier.startsWith('.') && !/\.[a-zA-Z0-9]+$/.test(specifier);
    if (
      !isProjectSource ||
      !isRelativeWithoutExtension ||
      !['ERR_MODULE_NOT_FOUND', 'ERR_UNSUPPORTED_DIR_IMPORT'].includes(error?.code)
    ) {
      throw error;
    }

    for (const candidate of [`${specifier}.ts`, `${specifier}/index.ts`]) {
      try {
        return await nextResolve(candidate, context);
      } catch (candidateError) {
        if (!['ERR_MODULE_NOT_FOUND', 'ERR_UNSUPPORTED_DIR_IMPORT'].includes(candidateError?.code)) {
          throw candidateError;
        }
      }
    }
    throw error;
  }
}
