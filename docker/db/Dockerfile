# SQL Server 2022 for testing exports. x86 only: runs under Rosetta on Apple Silicon.
FROM --platform=linux/amd64 mcr.microsoft.com/mssql/server:2022-latest
ENV ACCEPT_EULA=Y MSSQL_PID=Developer
EXPOSE 1433
HEALTHCHECK --start-period=30s --interval=10s CMD /opt/mssql-tools18/bin/sqlcmd -S localhost -U sa -P "$MSSQL_SA_PASSWORD" -C -Q "SELECT 1" -b -o /dev/null || exit 1
