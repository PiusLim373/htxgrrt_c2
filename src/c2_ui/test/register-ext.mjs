// Lets node load src/ modules the way Vite does: relative imports without ".js".
import { register } from 'node:module'

register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context)
  } catch (err) {
    if (err?.code !== 'ERR_MODULE_NOT_FOUND' || !/^\\.\\.?\\//.test(specifier) || /\\.[cm]?js$/.test(specifier)) throw err
    return next(specifier + '.js', context)
  }
}`))
