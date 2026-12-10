## Feedback

- My ETL Agent failed in few scenarios like when I exported one time databse created and I wantedly  
  deleted wholw data base. But when I export agin it failed saying "Why it failed
  The database in the connection string does not exist." or "The export failed because the database named in the connection string does not exist. No batches were processed ". when we export again our agent should first see whether it present or not else create a databse and so on.
- feature misunderstand currently it says for limit liek below "Storage limit in MB (optional)
  e.g. 10240 for a 10 GB plan
  The SQL agent compares the storage a load needs with what is left under this limit and stops before inserting when it does not fit. SQL cannot read free disk space, so without a limit it only reports sizes.

Checked before saving and stored on the server in targets.config.json. From then on only its name is shown, here and when exporting.

" But i want something different Like Imagine I have a dataset of 1 Million records and multiple tables. Which takes around 200MB storage but my db actually has 100MB left. if without checking I started inserting it fials the job right. i want my SQL Agent and ETL agent approximatley calculate the current dataset storage needed and check the actual capscityor storage our databse has. if it is less than needed space then tell user about this issue so he ca take possivle actions. "We dont set any explicit limits for this" Everything works based on connection string.
