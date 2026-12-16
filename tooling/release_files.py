"""Select reproducible source files for application and plugin distributions."""

OMIT_DIRS = {'__pycache__', 'node_modules', 'build', 'dist', 'attachments', 'private', 'data'}
OMIT_FILES = {'credentials.json', 'secrets.json'}
SOURCE_SUFFIXES = {
    '.py', '.mjs', '.js', '.html', '.css', '.json', '.md', '.txt', '.sql', '.svg',
    '.png', '.jpg', '.jpeg', '.webp', '.ico', '.gif', '.woff', '.woff2', '.ttf',
    '.ps1', '.cmd', '.sh', '.yaml', '.yml', '.toml', '.csv', '.license',
}


def check_path(path, directory):
    if path.is_symlink() or path.resolve() != directory / path.relative_to(directory):
        raise ValueError(f'{path.relative_to(directory)}：插件发布目录不能包含链接')


def source_files(directory, parent):
    for path in sorted(parent.iterdir()):
        if (path.name.startswith('.') or path.name.casefold() in OMIT_DIRS | OMIT_FILES
                or path.name.endswith('.files')):
            continue
        check_path(path, directory)
        if path.is_dir():
            yield from source_files(directory, path)
        elif path.is_file() and (path.suffix.lower() in SOURCE_SUFFIXES or path.name in {'LICENSE', 'NOTICE'}):
            yield path.relative_to(directory)
