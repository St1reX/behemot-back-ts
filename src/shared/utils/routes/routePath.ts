import path from 'node:path';

export function toKebabCase(str: string): string {
    return str.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase();
}

export function getRouteModule(modulesPath: string, routeFile: string) {
    const segments = path.relative(modulesPath, path.dirname(routeFile))
        .split(path.sep)
        .filter((segment) => segment !== 'routes');
    return {
        name: segments.at(-1) ?? '',
        mountPath: toKebabCase(segments.join('/')),
    };
}
