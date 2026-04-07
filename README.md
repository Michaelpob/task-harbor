# Task Harbor

App web ligera para gestionar tareas con login, sesiones por cookie y almacenamiento en MariaDB/MySQL.

## Arranque

```bash
npm start
```

Abre [http://localhost:3000](http://localhost:3000) y crea tu cuenta desde la propia interfaz.

## Conexion XAMPP

La app usa por defecto esta conexion local:

- Host: `127.0.0.1`
- Puerto: `3306`
- Usuario: `root`
- Contrasena: vacia
- Base de datos: `task_harbor`

Puedes ver la base en phpMyAdmin desde [http://localhost/phpmyadmin](http://localhost/phpmyadmin).
Si quieres cambiar la conexion, define estas variables de entorno antes de arrancar:

- `DB_HOST`
- `DB_PORT`
- `DB_USER`
- `DB_PASSWORD`
- `DB_NAME`
- `DB_URL`

La app tambien detecta automaticamente variables tipicas de Railway:

- `MYSQLHOST`
- `MYSQLPORT`
- `MYSQLUSER`
- `MYSQLPASSWORD`
- `MYSQLDATABASE`
- `MYSQL_URL`

## Abrir Sin Terminal

En Windows puedes hacer doble clic sobre `Abrir Task Harbor.cmd`.
Ese archivo lanza PowerShell en segundo plano, reinicia el servidor del proyecto y abre `http://localhost:3000` en el navegador.

## Despliegue En Internet

La ruta mas simple para este proyecto es Railway:

1. Sube este proyecto a GitHub.
2. Crea un proyecto en Railway y conecta el repositorio.
3. Agrega una base MySQL al mismo proyecto.
4. En la app, define al menos `NODE_ENV=production`.
5. Railway inyecta `PORT` y tambien variables como `MYSQLHOST`, `MYSQLPORT`, `MYSQLUSER`, `MYSQLPASSWORD`, `MYSQLDATABASE` y `MYSQL_URL`.
6. El archivo `railway.json` ya deja configurado `npm start` y el healthcheck en `/api/health`.
7. Cuando el deploy termine, abre el dominio publico que Railway te asigne.

El proyecto ya esta preparado para este escenario:

- escucha el `PORT` del hosting
- expone `/api/health`
- usa cookies seguras en produccion
- acepta `DB_URL`, `DATABASE_URL` y `MYSQL_URL`
- acepta variables MySQL separadas

## Que incluye

- Registro e inicio de sesion.
- CRUD de tareas con estados, prioridad y fecha limite.
- Persistencia en MySQL/MariaDB dentro de la base `task_harbor`.
- UI responsive sin dependencias externas.
- Migracion automatica desde `data/task-harbor.db` si existia informacion previa en SQLite.
- Preparacion para deploy en Railway con `railway.json` y `/api/health`.
- Prueba automatizada del flujo principal con `npm test`.

## Scripts

```bash
npm start
npm run dev
npm test
```
