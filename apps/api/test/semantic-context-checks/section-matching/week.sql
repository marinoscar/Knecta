-- Sales of a week by store
select s.CITY, sum(o.NET_AMOUNT) as net
from SALES.ORDERS o
join SALES.STORES s on s.STORE_ID = o.STORE_ID
group by s.CITY;
