- Instead of /en or /ar just maintain state to chnage arabic or english.

- when user prompt is taht conatins some create databse and other with schema I want you to extract schema design only. undertsand context because many people may copy paste all schema file that contains create databse so dont trigger guardail so.

```
use this and create 100 records
-- Create Database
CREATE DATABASE CompanyDB;
GO

USE CompanyDB;
GO

-- Departments Table
CREATE TABLE Departments (
DepartmentID INT IDENTITY(1,1) PRIMARY KEY,
DepartmentName NVARCHAR(100) NOT NULL,
Location NVARCHAR(100),
CreatedAt DATETIME2 DEFAULT SYSDATETIME()
);
GO

-- Employees Table
CREATE TABLE Employees (
EmployeeID INT IDENTITY(1,1) PRIMARY KEY,
FirstName NVARCHAR(50) NOT NULL,
LastName NVARCHAR(50) NOT NULL,
Email NVARCHAR(150) UNIQUE NOT NULL,
Phone NVARCHAR(20),
JobTitle NVARCHAR(100),
Salary DECIMAL(12,2),
HireDate DATE DEFAULT CAST(GETDATE() AS DATE),
DepartmentID INT,

CONSTRAINT FK_Employees_Departments
FOREIGN KEY (DepartmentID)
REFERENCES Departments(DepartmentID)
);
GO

```

- When user selects any domain specific card ask him questions like Do you have your schema (yes/no) if yes ask them to attach files or pastes text else ask them shoud I create a schema then first create schema, and show schema to them to get confirmation if they say no ask tehm what need to update or fix. if ok create some sample data like 5 records and preview it ans ask if this ok and create large rows by asking the quantity of rows exactly or approx whaterver.

- after creating ask them should I insert data to database just yes or no if yes continue the etl process by triggering to slect or add db connection string and go on.
